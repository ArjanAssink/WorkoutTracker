import Foundation
import FoundationModels

/// Answers questions about the training data with Apple's on-device model (Foundation
/// Models, iOS 26, Apple Intelligence). The model runs on the phone; the data comes from
/// the server's briefs (`GET /api/brief/{topic}`, `src/mcp/briefs.ts`): a few lines of text
/// each, because the model's whole context — instructions, tools, question, every tool result
/// and the answer — is about 4,000 tokens. The server does the arithmetic; the model picks a
/// brief and phrases the answer. Backlog item 15.
@MainActor
final class Assistant: ObservableObject {
    struct Turn: Identifiable {
        let id = UUID()
        let question: String
        var answer: String?
        var failed = false
        /// The briefs the model read for this answer, shown under it so a misreading shows.
        var sources: [BriefLog.Entry] = []
    }

    @Published private(set) var turns: [Turn] = []
    @Published private(set) var thinking = false

    private var session: LanguageModelSession?
    private var sessionDay: String?
    private let log = BriefLog()

    /// Nil when the model can be used; otherwise why not, in words for the screen.
    var unavailableReason: String? {
        switch SystemLanguageModel.default.availability {
        case .available:
            return nil
        case .unavailable(.deviceNotEligible):
            return "This iPhone can't run Apple's on-device model."
        case .unavailable(.appleIntelligenceNotEnabled):
            return "Turn on Apple Intelligence in Settings → Apple Intelligence & Siri to ask questions."
        case .unavailable(.modelNotReady):
            return "Apple's on-device model is still downloading. Try again in a few minutes."
        case .unavailable:
            return "Apple's on-device model isn't available right now."
        }
    }

    /// Loads the model ahead of the first question, so the first answer comes sooner.
    func prewarm(settings: AppSettings) {
        guard unavailableReason == nil, let session = currentSession(settings: settings) else { return }
        session.prewarm()
    }

    func reset() {
        session = nil
        turns = []
    }

    func ask(_ question: String, settings: AppSettings) async {
        let question = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !thinking else { return }
        turns.append(Turn(question: question))
        let index = turns.count - 1
        if let reason = unavailableReason {
            finish(index, answer: reason, failed: true)
            return
        }
        guard let session = currentSession(settings: settings) else {
            finish(index, answer: "Set the server and API key first.", failed: true)
            return
        }
        thinking = true
        defer { thinking = false }
        _ = await log.drain()
        var answer: String
        var failed = false
        do {
            answer = try await respond(session, to: question)
        } catch let error as LanguageModelSession.GenerationError {
            failed = true
            switch error {
            case .exceededContextWindowSize:
                // Follow-ups pile up tool results; start a fresh conversation and ask once more.
                self.session = nil
                _ = await log.drain()
                if let fresh = currentSession(settings: settings), let retried = try? await respond(fresh, to: question) {
                    answer = retried
                    failed = false
                } else {
                    answer = "That needed more data than the on-device model can hold. Try a narrower question."
                }
            case .guardrailViolation:
                answer = "Apple's model declined to answer that one. Try rephrasing it."
            default:
                answer = "The model failed: \(error.localizedDescription)"
            }
        } catch {
            failed = true
            answer = "The model failed: \(error.localizedDescription)"
        }
        finish(index, answer: answer, failed: failed, sources: await log.drain())
    }

    private func respond(_ session: LanguageModelSession, to question: String) async throws -> String {
        let response = try await session.respond(to: question, options: GenerationOptions(temperature: 0.2))
        return response.content
    }

    private func finish(_ index: Int, answer: String, failed: Bool = false, sources: [BriefLog.Entry] = []) {
        guard turns.indices.contains(index) else { return }
        turns[index].answer = answer
        turns[index].failed = failed
        turns[index].sources = sources
    }

    /// One conversation per day: the instructions carry today's date, so a session kept past
    /// midnight would date "yesterday" wrongly.
    private func currentSession(settings: AppSettings) -> LanguageModelSession? {
        let today = Self.dayFormatter.string(from: Date())
        if let session, sessionDay == today { return session }
        guard let base = settings.endpoint(path: "api")?.deletingLastPathComponent(), !settings.apiKey.isEmpty else { return nil }
        let client = BriefClient(base: base, key: settings.apiKey, log: log)
        let made = LanguageModelSession(tools: Self.tools(client), instructions: Self.instructions(today: Date()))
        session = made
        sessionDay = today
        return made
    }

    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .iso8601)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static func instructions(today: Date) -> String {
        let long = DateFormatter()
        long.locale = Locale(identifier: "en_GB")
        long.dateFormat = "EEEE d MMMM yyyy"
        return """
        You answer questions about one person's training: lifting, BJJ, Capoeira, other workouts, \
        body weight, sleep and recovery. Today is \(long.string(from: today)) (\(dayFormatter.string(from: today))).
        Always call a tool before answering and use only what the tools return. Never invent or estimate a number.
        Quote numbers exactly as the tool gives them, with units and dates.
        Answer in at most four short sentences of plain text. No markdown, no lists.
        If a tool says nothing matches, say so and mention the options it lists.
        e1RM means estimated one-rep max. "In reserve" means reps left before failure.
        """
    }

    private static func tools(_ client: BriefClient) -> [any Tool] {
        [
            LiftHistoryTool(client: client),
            LiftSessionsTool(client: client),
            EvaluateSessionTool(client: client),
            ReadinessTool(client: client),
            WeeklyGoalsTool(client: client),
            TrainingTotalsTool(client: client),
            RecentWorkoutsTool(client: client),
            BodyWeightTool(client: client),
            SleepRecoveryTool(client: client),
        ]
    }
}

// MARK: - The server's briefs

/// What the model read, kept for the screen.
actor BriefLog {
    struct Entry: Identifiable, Sendable {
        let id = UUID()
        let request: String
        let text: String
    }

    private var entries: [Entry] = []

    func add(_ entry: Entry) { entries.append(entry) }

    func drain() -> [Entry] {
        defer { entries = [] }
        return entries
    }
}

struct BriefClient: Sendable {
    let base: URL
    let key: String
    let log: BriefLog

    /// One brief as text. Failures come back as text too, so the model can say what went
    /// wrong instead of the whole answer failing.
    func fetch(_ topic: String, _ params: [String: String?] = [:]) async -> String {
        var components = URLComponents(url: base.appendingPathComponent("api/brief/\(topic)"), resolvingAgainstBaseURL: false)
        let items = params.compactMap { key, value -> URLQueryItem? in
            guard let value, !value.isEmpty else { return nil }
            return URLQueryItem(name: key, value: value)
        }.sorted { $0.name < $1.name }
        components?.queryItems = items.isEmpty ? nil : items
        guard let url = components?.url else { return "Error: could not build the request." }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue(key, forHTTPHeaderField: "x-api-key")
        request.setValue("workout-sync-ios", forHTTPHeaderField: "x-client")
        let label = ([topic] + items.map { "\($0.name)=\($0.value ?? "")" }).joined(separator: " ")
        let text: String
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let reply = try? JSONDecoder().decode(Reply.self, from: data)
            text = status == 200 ? (reply?.text ?? "Error: empty reply.") : "Error: \(reply?.error ?? "the server answered \(status)")."
        } catch {
            text = "Error: the server could not be reached (\(error.localizedDescription))."
        }
        await log.add(.init(request: label, text: text))
        return text
    }

    private struct Reply: Decodable {
        let text: String?
        let error: String?
    }
}

private func clamp(_ value: Int?, _ range: ClosedRange<Int>) -> String? {
    value.map { String(min(max($0, range.lowerBound), range.upperBound)) }
}

// MARK: - Tools (one per brief)

struct LiftHistoryTool: Tool {
    let client: BriefClient
    let name = "liftHistory"
    let description = "One lift's history: best ever, best in the last 12 months, latest top sets with estimated one-rep max, and the trend. Use for 'how is my bench going', PRs, strength progress."

    @Generable
    struct Arguments {
        @Guide(description: "The lift as the user said it, e.g. bench, squat, deadlift, pull-up, overhead press, SSB squat")
        var lift: String
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("lift", ["lift": arguments.lift])
    }
}

struct LiftSessionsTool: Tool {
    let client: BriefClient
    let name = "liftSessions"
    let description = "Logged gym sessions, newest first, with the sets done (kg × reps) and each session's rating. Optionally only sessions containing one lift. Use for 'what did I bench last week', 'my last few sessions'."

    @Generable
    struct Arguments {
        @Guide(description: "Only sessions with this lift, e.g. bench, pull-up. Leave empty for all exercises.")
        var lift: String?
        @Guide(description: "How many sessions, 1 to 8. Default 3, or 6 with a lift.")
        var count: Int?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("lift-sessions", ["lift": arguments.lift, "limit": clamp(arguments.count, 1...8)])
    }
}

struct EvaluateSessionTool: Tool {
    let client: BriefClient
    let name = "evaluateSession"
    let description = "How one lifting session went against previous ones: a rating, a diagnosis from duration, heart rate and recovery, and one line per exercise. Default is the latest session."

    @Generable
    struct Arguments {
        @Guide(description: "The session's date as YYYY-MM-DD. Leave empty for the latest session.")
        var date: String?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("session", ["session": arguments.date])
    }
}

struct ReadinessTool: Tool {
    let client: BriefClient
    let name = "readiness"
    let description = "Today's readiness to train: a verdict, last night's recovery score with its parts (sleep, HRV, wake-ups), and the training load ratio."

    @Generable
    struct Arguments {
        @Guide(description: "A past day as YYYY-MM-DD. Leave empty for today.")
        var date: String?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("readiness", ["date": arguments.date])
    }
}

struct WeeklyGoalsTool: Tool {
    let client: BriefClient
    let name = "weeklyGoals"
    let description = "Week-by-week verdicts against the weekly session targets (strength, BJJ, Capoeira), the current streak, and effort against a typical week. Includes this week so far."

    @Generable
    struct Arguments {
        @Guide(description: "How many weeks, 1 to 12. Default 4.")
        var weeks: Int?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("weeks", ["weeks": clamp(arguments.weeks, 1...12)])
    }
}

struct TrainingTotalsTool: Tool {
    let client: BriefClient
    let name = "trainingTotals"
    let description = "Totals over the last N days: number of workouts, time, distance and effort, split by activity. Use for 'how much did I train this month', 'how many BJJ classes'."

    @Generable
    struct Arguments {
        @Guide(description: "Days back from today. Default 28.")
        var days: Int?
        @Guide(description: "Only one activity, e.g. BJJ, Capoeira, strength, running, cycling, walking. Leave empty for all.")
        var activity: String?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("training", ["days": clamp(arguments.days, 1...3650), "activity": arguments.activity])
    }
}

struct RecentWorkoutsTool: Tool {
    let client: BriefClient
    let name = "recentWorkouts"
    let description = "Individual workouts, newest first: date and time, activity, duration, distance, average heart rate, effort. Use for 'when did I last…', 'how long was my last run'."

    @Generable
    struct Arguments {
        @Guide(description: "Days back from today, up to 365. Default 14.")
        var days: Int?
        @Guide(description: "Only one activity, e.g. BJJ, Capoeira, strength, running. Leave empty for all.")
        var activity: String?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("workouts", ["days": clamp(arguments.days, 1...365), "activity": arguments.activity])
    }
}

struct BodyWeightTool: Tool {
    let client: BriefClient
    let name = "bodyWeight"
    let description = "Body weight over the last N days: latest weigh-in, 7-day averages at the start and end, the change, lowest and highest."

    @Generable
    struct Arguments {
        @Guide(description: "Days back from today. Default 30.")
        var days: Int?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("weight", ["days": clamp(arguments.days, 7...3650)])
    }
}

struct SleepRecoveryTool: Tool {
    let client: BriefClient
    let name = "sleepRecovery"
    let description = "Sleep and recovery per night: recovery rating, hours asleep, HRV, resting heart rate, steps, and the typical night."

    @Generable
    struct Arguments {
        @Guide(description: "Nights back from today, 1 to 14. Default 7.")
        var nights: Int?
    }

    func call(arguments: Arguments) async throws -> String {
        await client.fetch("recovery", ["days": clamp(arguments.nights, 1...14)])
    }
}
