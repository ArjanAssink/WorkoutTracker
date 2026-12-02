import SwiftUI

/// "Ask": a question by voice or keyboard, answered on the phone by Apple's model from the
/// server's briefs. Tap the microphone to talk, tap again to send. Each answer shows the
/// briefs it was built from, so a misread number can be checked. Backlog item 15.
struct AskView: View {
    @EnvironmentObject private var settings: AppSettings
    @ObservedObject var assistant: Assistant
    var onDone: () -> Void

    @StateObject private var speech = SpeechInput()
    @State private var draft = ""
    @FocusState private var typing: Bool

    private let suggestions = [
        "How is my bench going?",
        "How did my last lifting session go?",
        "Am I ready to train today?",
        "How many BJJ classes in the last 4 weeks?",
        "How did I sleep this week?",
        "What's my weight trend this month?",
    ]

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        if let reason = assistant.unavailableReason {
                            Label(reason, systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.secondary)
                        }
                        if assistant.turns.isEmpty {
                            Suggestions(items: suggestions) { send($0) }
                        }
                        ForEach(assistant.turns) { turn in
                            TurnView(turn: turn).id(turn.id)
                        }
                        if assistant.thinking {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text("Thinking on the phone…").foregroundStyle(.secondary)
                            }
                            .id("thinking")
                        }
                    }
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: assistant.turns.count) { _, _ in
                    guard let last = assistant.turns.last?.id else { return }
                    withAnimation { scroll.scrollTo(last, anchor: .top) }
                }
            }
            .safeAreaInset(edge: .bottom) { inputBar }
            .navigationTitle("Ask")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("New") { assistant.reset() }
                        .disabled(assistant.turns.isEmpty || assistant.thinking)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", action: onDone)
                }
            }
        }
        .onAppear { assistant.prewarm(settings: settings) }
        .onChange(of: speech.text) { _, heard in
            if speech.listening { draft = heard }
        }
        .onDisappear {
            Task { _ = await speech.stop() }
        }
    }

    private var inputBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = speech.error {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            HStack(alignment: .bottom, spacing: 10) {
                TextField(speech.listening ? "Listening…" : "Ask about your training", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .focused($typing)
                    .submitLabel(.send)
                    .onSubmit { send(draft) }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18))
                if !draft.isEmpty && !speech.listening {
                    Button { send(draft) } label: {
                        Image(systemName: "arrow.up.circle.fill").font(.system(size: 32))
                    }
                    .disabled(assistant.thinking)
                    .accessibilityLabel("Send")
                }
                Button(action: toggleListening) {
                    ZStack {
                        Circle().fill(speech.listening ? Color.red : Color.accentColor).frame(width: 44, height: 44)
                        if speech.preparing {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: speech.listening ? "stop.fill" : "mic.fill").foregroundStyle(.white)
                        }
                    }
                }
                .disabled(assistant.thinking || speech.preparing)
                .accessibilityLabel(speech.listening ? "Stop and send" : "Speak a question")
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private func toggleListening() {
        Task {
            if speech.listening {
                let heard = await speech.stop()
                if !heard.isEmpty { send(heard) }
            } else {
                typing = false
                draft = ""
                await speech.start()
            }
        }
    }

    private func send(_ question: String) {
        let question = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !assistant.thinking else { return }
        draft = ""
        speech.clear()
        typing = false
        Task { await assistant.ask(question, settings: settings) }
    }
}

private struct Suggestions: View {
    let items: [String]
    let pick: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Answered on this iPhone by Apple's on-device model, from your tracker's data.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            ForEach(items, id: \.self) { item in
                Button { pick(item) } label: {
                    Text(item)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(Color(.secondarySystemBackground), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

private struct TurnView: View {
    let turn: Assistant.Turn

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(turn.question).font(.headline)
            if let answer = turn.answer {
                Text(answer)
                    .foregroundStyle(turn.failed ? .secondary : .primary)
                    .textSelection(.enabled)
            }
            if !turn.sources.isEmpty {
                DisclosureGroup("Data used (\(turn.sources.count))") {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(turn.sources) { source in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(source.request).font(.caption.weight(.semibold))
                                Text(source.text)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                            }
                        }
                    }
                    .padding(.top, 6)
                }
                .font(.footnote)
            } else if turn.answer != nil && !turn.failed {
                Text("No data was looked up for this answer — don't trust its numbers.")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
        }
    }
}

/// The dashboard's button that opens Ask.
struct AskButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label {
                Text("Ask").font(.headline)
            } icon: {
                Image(systemName: "waveform")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(.regularMaterial, in: Capsule())
            .shadow(radius: 3)
        }
        .accessibilityLabel("Ask about your training")
    }
}
