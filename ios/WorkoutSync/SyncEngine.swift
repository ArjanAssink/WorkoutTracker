import Foundation
import HealthKit
import UIKit
import UserNotifications

/// One sync attempt, as the sync screen lists it.
struct SyncAttempt: Codable, Identifiable, Equatable {
    var id: Date { at }
    let at: Date
    /// "Manual", "On open", "Background", "After unlock", "Recorded".
    let trigger: String
    let ok: Bool
    /// Workouts sent; 0 for a failure or a quiet sync.
    let sent: Int
    let summary: String
}

/// Sends new workouts to the backend. Backlog item 6.
///
/// An `HKAnchoredObjectQuery` returns only what was added since the saved anchor, and the
/// anchor is saved **only after every chunk got a 2xx** — a failed post is retried next time
/// rather than lost. Re-sending is harmless: ids are derived, so the backend upserts.
/// The very first run reaches back 30 days only; older history came in through the export.
@MainActor
final class SyncEngine: ObservableObject {
    @Published private(set) var syncing = false
    @Published private(set) var lastSuccess: Date?
    /// The last 10 attempts, newest first. Status is always read from here, so the
    /// screen can no longer say "failed" next to a sync that succeeded after it.
    @Published private(set) var history: [SyncAttempt] = []
    /// Something about the app rather than one sync (background delivery off, a reset).
    @Published private(set) var notice: String?

    /// Whether the most recent attempt failed; the dashboard chip turns amber on it.
    var lastFailed: Bool { history.first.map { !$0.ok } ?? false }
    /// The latest attempt in words, for the dashboard chip's tooltip.
    var lastResult: String? {
        history.first.map { "\($0.trigger) sync\($0.ok ? "" : " failed"): \($0.summary)" }
    }

    private let store = HKHealthStore()
    private let settings: AppSettings
    private let defaults = UserDefaults.standard
    private static let anchorKey = "workoutAnchor"
    private static let cutoffKey = "workoutCutoff"
    private static let lastSuccessKey = "lastSuccess"
    private static let historyKey = "syncHistory"
    private static let historyLimit = 10
    /// A real failure (not a locked phone) with no success after it this long → notification.
    private static let failureAlertDelay: TimeInterval = 60 * 60
    private static let failureAlertID = "sync-failing"
    private static let recordsDayKey = "recordsSyncedDay"
    /// Small, because each workout carries its heart-rate samples (and its route): a two-hour
    /// session from a strap that reads every second is ~7,200 samples, a few hundred KB of JSON.
    private static let chunkSize = 5

    init(settings: AppSettings) {
        self.settings = settings
        lastSuccess = defaults.object(forKey: Self.lastSuccessKey) as? Date
        if let data = defaults.data(forKey: Self.historyKey),
           let saved = try? JSONDecoder().decode([SyncAttempt].self, from: data) {
            history = saved
        }
        // HealthKit cannot be read while the phone is locked, so a wake then fails. Retry
        // the moment it unlocks instead of waiting for the app to be opened.
        NotificationCenter.default.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.lastFailed else { return }
                await self.syncInBackground(trigger: "After unlock")
            }
        }
    }

    /// Backlog item 7. Registers for HealthKit background delivery: iOS wakes the app when a
    /// workout is saved — even after the app was swiped away — and runs the observer.
    /// Must be called at every launch, background launches included, before anything else.
    /// The observer also fires once right after registering, which doubles as a launch sync.
    func startObserving() {
        // Workouts, and the two health records that arrive once a day and matter that day:
        // the night's sleep and the morning weigh-in. Everything else rides along.
        for type in [HKObjectType.workoutType(), HKCategoryType(.sleepAnalysis), HKQuantityType(.bodyMass)] as [HKSampleType] {
            observe(type)
        }
    }

    private func observe(_ type: HKSampleType) {
        let query = HKObserverQuery(sampleType: type, predicate: nil) { [weak self] _, completion, error in
            Task { @MainActor in
                if let error {
                    self?.log(SyncAttempt(at: Date(), trigger: "Background", ok: false, sent: 0,
                                          summary: "observer error: \(error.localizedDescription)"))
                } else {
                    await self?.syncInBackground()
                }
                // Always call it: HealthKit backs off delivery for apps that don't.
                completion()
            }
        }
        store.execute(query)
        store.enableBackgroundDelivery(for: type, frequency: .immediate) { [weak self] ok, error in
            guard !ok else { return }
            Task { @MainActor in
                self?.notice = "Background delivery unavailable: \(error?.localizedDescription ?? "unknown")"
            }
        }
    }

    /// Shows the Health permission sheet for any type not asked about yet (new types arrive
    /// with app updates); returns at once when everything was asked before. Foreground only.
    func authorize() async {
        guard HKHealthStore.isHealthDataAvailable() else { return }
        try? await store.requestAuthorization(toShare: [], read: HealthRecords.readTypes)
        // For the "sync has been failing" alert; asked once, like the recorder's.
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }

    /// Asks iOS for extra time so a post started in the background can finish.
    private func syncInBackground(trigger: String? = nil) async {
        let app = UIApplication.shared
        var task: UIBackgroundTaskIdentifier = .invalid
        task = app.beginBackgroundTask(withName: "workout-sync") {
            app.endBackgroundTask(task)
            task = .invalid
        }
        let inForeground = app.applicationState == .active
        await sync(trigger: trigger ?? (inForeground ? "On open" : "Background"))
        if task != .invalid { app.endBackgroundTask(task) }
    }

    /// Returns true when everything new was delivered (or there was nothing to send).
    @discardableResult
    func sync(trigger: String? = nil) async -> Bool {
        guard !syncing else { return false }
        let label = trigger ?? "Manual"
        guard settings.isConfigured else {
            notice = "Set the server and API key first"
            return false
        }
        syncing = true
        defer { syncing = false }

        do {
            let query = HKAnchoredObjectQueryDescriptor(
                predicates: [.workout(HKQuery.predicateForSamples(withStart: cutoff(), end: nil))],
                anchor: loadAnchor()
            )
            let result = try await query.result(for: store)
            let workouts = result.addedSamples.sorted { $0.startDate < $1.startDate }

            var written = 0, skipped = 0, merged = 0
            for start in stride(from: 0, to: workouts.count, by: Self.chunkSize) {
                var chunk: [[String: Any]] = []
                for w in workouts[start..<min(start + Self.chunkSize, workouts.count)] {
                    chunk.append(await WorkoutPayload.enriched(w, store: store))
                }
                let reply = try await post(WorkoutPayload.body(workouts: chunk))
                written += reply.written
                skipped += reply.skipped
                merged += reply.duplicatesMerged
            }

            saveAnchor(result.newAnchor)
            let records = try await syncRecords()
            let now = Date()
            lastSuccess = now
            defaults.set(now, forKey: Self.lastSuccessKey)
            let health = "health data: \(records.days) day\(records.days == 1 ? "" : "s")"
            var text = workouts.isEmpty ? "No new workouts" : "Sent \(workouts.count): \(written) written"
            if skipped > 0 { text += ", \(skipped) rejected" }
            if merged > 0 { text += ", \(merged) duplicates merged" }
            log(SyncAttempt(at: now, trigger: label, ok: true, sent: workouts.count, summary: "\(text) · \(health)"))
            return true
        } catch {
            // While the phone is locked HealthKit is unreadable ("Protected health data is
            // inaccessible"); the anchor stays put, and the unlock retry catches up.
            let locked = (error as? HKError)?.code == .errorDatabaseInaccessible
            let text = locked ? "phone locked, Health data unreadable · retries on unlock" : error.localizedDescription
            log(SyncAttempt(at: Date(), trigger: label, ok: false, sent: 0, summary: text), alert: !locked)
            return false
        }
    }

    /// Forget the anchor so the next sync re-sends the last 30 days. Harmless (upserts).
    func reset() {
        defaults.removeObject(forKey: Self.anchorKey)
        defaults.removeObject(forKey: Self.cutoffKey)
        defaults.removeObject(forKey: Self.recordsDayKey)
        notice = "Reset: next sync re-sends the last 30 days"
    }

    private struct Reply: Decodable {
        var written: Int = 0
        var skipped: Int = 0
        var duplicatesMerged: Int = 0
        var recordsReceived: Int = 0

        enum CodingKeys: String, CodingKey { case written, skipped, duplicatesMerged, recordsReceived }
        init() {}
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            written = try c.decodeIfPresent(Int.self, forKey: .written) ?? 0
            skipped = try c.decodeIfPresent(Int.self, forKey: .skipped) ?? 0
            duplicatesMerged = try c.decodeIfPresent(Int.self, forKey: .duplicatesMerged) ?? 0
            recordsReceived = try c.decodeIfPresent(Int.self, forKey: .recordsReceived) ?? 0
        }
    }

    private struct HTTPError: LocalizedError {
        let status: Int
        let body: String
        var errorDescription: String? { "server answered \(status) \(body.prefix(200))" }
    }

    /// Weight, sleep, resting HR, HRV, respiratory rate, SpO2, wrist temperature, breathing
    /// disturbances, daylight and steps — whole days, from noon the day before the last
    /// synced day (the server writes only days after that date; see nativeRecords.ts).
    private func syncRecords() async throws -> (days: Int, records: Int) {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let oldest = calendar.date(byAdding: .day, value: -30, to: today)!
        var firstDay = oldest
        if let last = defaults.object(forKey: Self.recordsDayKey) as? Date,
           let before = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: last)) {
            firstDay = max(before, oldest)
        }
        let from = calendar.date(byAdding: .hour, value: 12, to: firstDay)!
        let records = await HealthRecords.collect(since: from, store: store)
        let body = try WorkoutPayload.body(workouts: [], extra: [
            "records": records,
            "recordsWindow": ["from": WorkoutPayload.appleDate(from)],
        ])
        let reply = try await post(body)
        // A server that predates the records path answers 200 and ignores them; moving the
        // window on would skip those days for good (seen right after a deploy, while some
        // instances still ran the old code). Only a confirmed count moves it.
        if !records.isEmpty && reply.recordsReceived != records.count {
            throw HTTPError(status: 200, body: "server took \(reply.recordsReceived) of \(records.count) health records; will retry")
        }
        defaults.set(Date(), forKey: Self.recordsDayKey)
        let days = calendar.dateComponents([.day], from: firstDay, to: today).day ?? 0
        return (days, records.count)
    }

    private func post(_ body: Data) async throws -> Reply {
        guard var request = settings.request(path: "api/ingest/health-auto-export", method: "POST") else {
            throw HTTPError(status: 0, body: "bad server address")
        }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw HTTPError(status: status, body: String(decoding: data, as: UTF8.self))
        }
        return (try? JSONDecoder().decode(Reply.self, from: data)) ?? Reply()
    }

    /// Fixed on the first run, so the anchored query keeps the same predicate afterwards.
    private func cutoff() -> Date {
        if let saved = defaults.object(forKey: Self.cutoffKey) as? Date { return saved }
        let date = Calendar.current.date(byAdding: .day, value: -30, to: Date()) ?? Date()
        defaults.set(date, forKey: Self.cutoffKey)
        return date
    }

    private func loadAnchor() -> HKQueryAnchor? {
        guard let data = defaults.data(forKey: Self.anchorKey) else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }

    private func saveAnchor(_ anchor: HKQueryAnchor) {
        if let data = try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true) {
            defaults.set(data, forKey: Self.anchorKey)
        }
    }

    /// Adds an attempt to the history. A run of quiet successes (every launch wakes three
    /// observers) collapses into its newest, so ten entries cover more than one app open.
    /// `alert`: a failure worth a notification if nothing succeeds within the hour.
    private func log(_ attempt: SyncAttempt, alert: Bool = false) {
        if attempt.ok, attempt.sent == 0, let top = history.first, top.ok, top.sent == 0,
           attempt.at.timeIntervalSince(top.at) < 10 * 60 {
            history.removeFirst()
        }
        history.insert(attempt, at: 0)
        if history.count > Self.historyLimit { history.removeLast(history.count - Self.historyLimit) }
        if let data = try? JSONEncoder().encode(history) { defaults.set(data, forKey: Self.historyKey) }

        let center = UNUserNotificationCenter.current()
        if attempt.ok {
            center.removePendingNotificationRequests(withIdentifiers: [Self.failureAlertID])
            center.removeDeliveredNotifications(withIdentifiers: [Self.failureAlertID])
        } else if alert {
            // Scheduled once per failing stretch: later failures must not push it back.
            let id = Self.failureAlertID, delay = Self.failureAlertDelay
            center.getPendingNotificationRequests { pending in
                guard !pending.contains(where: { $0.identifier == id }) else { return }
                let content = UNMutableNotificationContent()
                content.title = "Phone sync is failing"
                content.body = "Failed at \(attempt.at.formatted(date: .omitted, time: .shortened)) and has not succeeded since: \(attempt.summary). Open the app to retry."
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
                center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
            }
        }
    }
}
