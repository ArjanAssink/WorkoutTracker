import AVFoundation
import Foundation
import Speech

/// Push-to-talk speech to text, on the phone: iOS 26's `SpeechAnalyzer` with a
/// `SpeechTranscriber` module. The audio never leaves the device; the English model is
/// downloaded by iOS once (`AssetInventory`) and shared with other apps. Backlog item 16.
@MainActor
final class SpeechInput: ObservableObject {
    /// What has been heard so far: the settled text plus the guess still being revised.
    @Published private(set) var text = ""
    @Published private(set) var listening = false
    @Published private(set) var preparing = false
    @Published private(set) var error: String?

    private var settled = ""
    private let engine = AVAudioEngine()
    private var analyzer: SpeechAnalyzer?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var results: Task<Void, Never>?

    func start() async {
        guard !listening, !preparing else { return }
        error = nil
        settled = ""
        text = ""
        guard await AVAudioApplication.requestRecordPermission() else {
            error = "Microphone access is off. Turn it on in Settings → Privacy & Security → Microphone."
            return
        }
        preparing = true
        defer { preparing = false }
        do {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) else {
                error = "English speech recognition isn't available on this phone."
                return
            }
            let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            // First use only: iOS fetches the on-device English model.
            if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                try await install.downloadAndInstall()
            }
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
                error = "No audio format the speech model accepts."
                return
            }
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
            self.analyzer = analyzer
            input = continuation

            results = Task { [weak self] in
                do {
                    for try await result in transcriber.results {
                        guard let self else { return }
                        let piece = String(result.text.characters)
                        if result.isFinal {
                            self.settled += piece
                            self.text = self.settled
                        } else {
                            self.text = self.settled + piece
                        }
                    }
                } catch {
                    self?.error = "Transcription stopped: \(error.localizedDescription)"
                }
            }
            try await analyzer.start(inputSequence: stream)

            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try session.setActive(true, options: .notifyOthersOnDeactivation)

            let mic = engine.inputNode
            let micFormat = mic.outputFormat(forBus: 0)
            let converter = micFormat == format ? nil : AVAudioConverter(from: micFormat, to: format)
            // The tap runs on an audio thread: it touches only these locals, never `self`.
            mic.installTap(onBus: 0, bufferSize: 4096, format: micFormat) { buffer, _ in
                if let converted = SpeechInput.convert(buffer, with: converter, to: format) {
                    continuation.yield(AnalyzerInput(buffer: converted))
                }
            }
            engine.prepare()
            try engine.start()
            listening = true
        } catch {
            self.error = "Couldn't start listening: \(error.localizedDescription)"
            await teardown()
        }
    }

    /// Stops listening, waits for the last words to settle, and returns everything heard.
    func stop() async -> String {
        guard listening else { return text }
        await teardown()
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func clear() {
        settled = ""
        text = ""
    }

    private func teardown() async {
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        input?.finish()
        input = nil
        try? await analyzer?.finalizeAndFinishThroughEndOfInput()
        analyzer = nil
        await results?.value
        results = nil
        listening = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Microphone format → the analyzer's (usually 16 kHz mono). `nil` converter: already right.
    nonisolated private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter?, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard let converter else { return buffer }
        let ratio = format.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var handedOver = false
        var failure: NSError?
        let status = converter.convert(to: out, error: &failure) { _, inputStatus in
            if handedOver {
                inputStatus.pointee = .noDataNow
                return nil
            }
            handedOver = true
            inputStatus.pointee = .haveData
            return buffer
        }
        return status == .error || out.frameLength == 0 ? nil : out
    }
}
