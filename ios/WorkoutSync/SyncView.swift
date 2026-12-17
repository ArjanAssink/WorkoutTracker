import SwiftUI

/// The native screen: sync status and controls, settings, and the last 10 workouts from
/// HealthKit (tap one for the JSON it sends). Opened from the dashboard's phone-sync chip;
/// it is the whole app until a server and key are set.
struct SyncView: View {
    /// Set when shown as a sheet over the dashboard.
    var onDone: (() -> Void)?

    init(onDone: (() -> Void)? = nil) {
        self.onDone = onDone
    }
    @StateObject private var health = HealthStore()
    @EnvironmentObject private var settings: AppSettings
    @EnvironmentObject private var sync: SyncEngine
    @EnvironmentObject private var recorder: WorkoutRecorder
    @State private var showingSettings = false

    var body: some View {
        NavigationStack {
            List {
                if !settings.isConfigured {
                    Section {
                        Button("Set the server and API key") { showingSettings = true }
                    }
                }
                if settings.isConfigured {
                    Section("Sync") {
                        Button {
                            Task {
                                await sync.sync()
                                await health.requestAccessAndLoad()
                            }
                        } label: {
                            HStack {
                                Text("Sync now")
                                Spacer()
                                if sync.syncing { ProgressView() }
                            }
                        }
                        .disabled(sync.syncing)
                        SyncStatusView(latest: sync.history.first, lastSuccess: sync.lastSuccess)
                        if let notice = sync.notice {
                            Text(notice).font(.footnote).foregroundStyle(.secondary)
                        }
                        NavigationLink("Check against the server") {
                            SyncCheckView(settings: settings)
                        }
                    }
                    if !sync.history.isEmpty {
                        Section("Recent syncs") {
                            ForEach(sync.history) { SyncAttemptRow(attempt: $0) }
                        }
                    }
                }
                Section {
                    Button {
                        openRecorder()
                    } label: {
                        Label(recorder.isBusy ? "Back to the recording" : "Record a workout",
                              systemImage: "record.circle")
                    }
                }
                if let message = health.message {
                    Section { Text(message).foregroundStyle(.secondary) }
                }
                Section("Last 10 workouts") {
                    ForEach(health.workouts) { row in
                        NavigationLink {
                            PayloadView(row: row)
                        } label: {
                            WorkoutRowView(row: row)
                        }
                    }
                }
                Section {
                    Text("Build \(build)").font(.footnote).foregroundStyle(.secondary)
                    if settings.isConfigured {
                        Button("Re-send the last 30 days", role: .destructive) { sync.reset() }
                            .font(.footnote)
                    }
                }
            }
            .navigationTitle("Workout Sync")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if health.loading { ProgressView() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showingSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                }
                if let onDone {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done", action: onDone)
                    }
                }
            }
            .sheet(isPresented: $showingSettings) { SettingsView(settings: settings) }
            .refreshable { await health.requestAccessAndLoad() }
            .task { await health.requestAccessAndLoad() }
        }
    }

    /// The record screen covers the whole app, so this sheet goes first when it is one.
    private func openRecorder() {
        let show = { if recorder.isBusy { recorder.screenShown = true } else { recorder.open() } }
        if let onDone {
            onDone()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: show)
        } else {
            show()
        }
    }

    private var build: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let number = info?["CFBundleVersion"] as? String ?? "?"
        // Xcode Cloud builds carry their commit; a build from the Mac says so instead.
        let commit = info?["WorkoutSyncCommit"] as? String
        return "\(version) (\(number)) · " + (commit.map { "commit \($0)" } ?? "built on the Mac")
    }
}

/// One line on where sync stands, read from the latest attempt only: green when it
/// succeeded, red with the reason when it failed and nothing has succeeded since.
private struct SyncStatusView: View {
    let latest: SyncAttempt?
    let lastSuccess: Date?

    var body: some View {
        if let latest, !latest.ok {
            VStack(alignment: .leading, spacing: 4) {
                Label("Last sync failed \(latest.at.formatted(.relative(presentation: .named)))",
                      systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                Text(latest.summary).font(.subheadline).foregroundStyle(.secondary)
                Text(lastSuccess.map { "Not retried successfully yet · last success \($0.formatted(.relative(presentation: .named)))" }
                     ?? "No successful sync yet")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        } else if let latest {
            Label("Synced \(latest.at.formatted(.relative(presentation: .named)))", systemImage: "checkmark.circle.fill")
                .foregroundStyle(.green)
        } else {
            Text("Not synced yet").foregroundStyle(.secondary)
        }
    }
}

private struct SyncAttemptRow: View {
    let attempt: SyncAttempt

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: attempt.ok ? "checkmark.circle.fill" : "xmark.octagon.fill")
                .foregroundStyle(attempt.ok ? .green : .red)
                .accessibilityLabel(attempt.ok ? "Succeeded" : "Failed")
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text(attempt.trigger).font(.subheadline.weight(.medium))
                    Spacer()
                    Text(attempt.at.formatted(date: Calendar.current.isDateInToday(attempt.at) ? .omitted : .abbreviated,
                                              time: .shortened))
                        .font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                }
                Text(attempt.summary).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

private struct WorkoutRowView: View {
    let row: WorkoutRow

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(row.name).font(.headline)
                Spacer()
                Text(duration).monospacedDigit()
            }
            HStack {
                Text(row.start.formatted(date: .abbreviated, time: .shortened))
                Spacer()
                if let hr = row.averageHeartRate {
                    Text("\(Int(hr.rounded())) bpm avg")
                } else {
                    Text("no HR")
                }
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
            Text(row.source).font(.caption).foregroundStyle(.tertiary)
        }
    }

    private var duration: String {
        let f = DateComponentsFormatter()
        f.allowedUnits = [.hour, .minute]
        f.unitsStyle = .abbreviated
        return f.string(from: row.duration) ?? ""
    }
}

/// The body that would be posted for one workout (backlog item 4), to check by eye.
private struct PayloadView: View {
    let row: WorkoutRow

    var body: some View {
        ScrollView {
            Text(row.payload)
                .font(.system(.footnote, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
        }
        .navigationTitle(row.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Copy") { UIPasteboard.general.string = row.payload }
        }
    }
}

#Preview {
    let settings = AppSettings()
    return SyncView()
        .environmentObject(settings)
        .environmentObject(SyncEngine(settings: settings))
        .environmentObject(WorkoutRecorder(monitor: HeartRateMonitor(), sync: SyncEngine(settings: settings)))
}
