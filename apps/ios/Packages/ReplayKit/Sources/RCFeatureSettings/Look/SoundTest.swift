import AVFoundation
import Observation
import RCData

/// The test buttons of Settings, Sounds: one sound at a time, with the volume and the voice of the moment.
@MainActor @Observable
final class SoundTest: NSObject {
    enum Kind: CaseIterable, Hashable {
        case move, capture, check, lowTime, gameEnd, voice

        var title: String {
            switch self {
            case .move: "Move"
            case .capture: "Capture"
            case .check: "Check"
            case .lowTime: "Low-time tick"
            case .gameEnd: "Game end"
            case .voice: "Coach voice"
            }
        }

        var cue: SoundCue? {
            switch self {
            case .move: .move
            case .capture: .capture
            case .check: .check
            case .lowTime: .tenSeconds
            case .gameEnd: .gameEnd
            case .voice: nil
            }
        }

        /// A sound that is switched off cannot be tested, so its button says so by being off too.
        func canPlay(_ sound: SoundPreferences) -> Bool {
            guard sound.volume > 0 else { return false }
            return switch self {
            case .move, .capture, .check, .gameEnd: sound.board
            case .lowTime: sound.lowTimeTick
            case .voice: true
            }
        }
    }

    private(set) var playing: Kind?
    @ObservationIgnored private var end: Task<Void, Never>?
    @ObservationIgnored private lazy var speaker = AVSpeechSynthesizer()

    func play(_ kind: Kind, services: AppServices) {
        stop()
        playing = kind
        if let cue = kind.cue {
            services.sounds.play(cue)
            end = Task {
                try? await Task.sleep(for: .milliseconds(900))
                if !Task.isCancelled { playing = nil }
            }
        } else {
            let sound = services.prefs.value.sound
            let line = AVSpeechUtterance(string: "Nice. That knight jump wins the pawn on e5.")
            line.voice = AVSpeechSynthesisVoice(language: "en-GB")
            line.rate = AVSpeechUtteranceDefaultSpeechRate * Float(Double(sound.voiceRate.rawValue) ?? 1)
            line.volume = Float(sound.volume) / 100
            speaker.delegate = self
            speaker.speak(line)
        }
    }

    func stop() {
        end?.cancel()
        end = nil
        if playing == .voice { speaker.stopSpeaking(at: .immediate) }
        playing = nil
    }
}

extension SoundTest: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in if playing == .voice { playing = nil } }
    }
}
