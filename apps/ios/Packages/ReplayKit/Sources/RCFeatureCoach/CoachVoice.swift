import AVFoundation
import Observation
import RCChess
import RCData

/// Reads an answer aloud with the voice of the device.
@MainActor @Observable
final class CoachVoice: NSObject {
    /// The turn that is being read.
    private(set) var speaking: String?
    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func toggle(_ id: String, _ text: String, rate: SoundPreferences.VoiceRate) {
        let wasSpeaking = speaking
        stop()
        guard wasSpeaking != id else { return }
        let words = AVSpeechUtterance(string: Self.spoken(text))
        words.voice = AVSpeechSynthesisVoice(language: "en-US")
        words.rate = AVSpeechUtteranceDefaultSpeechRate * Float(rate.rawValue)!
        speaking = id
        synthesizer.speak(words)
    }

    func stop() {
        speaking = nil
        synthesizer.stopSpeaking(at: .immediate)
    }

    fileprivate func ended() { speaking = nil }

    /// "19.Rxf5" → "rook takes f5"
    static func spoken(_ text: String) -> String {
        MoveText.parts(text).map { part in
            guard let san = part.san else { return part.text }
            if san.hasPrefix("O-O-O") { return "castles queenside" }
            if san.hasPrefix("O-O") { return "castles kingside" }
            let pieces: [Character: String] = ["K": "king", "Q": "queen", "R": "rook", "B": "bishop", "N": "knight"]
            var words: [String] = []
            for character in san {
                if let piece = pieces[character] { words.append(piece) } else if character == "x" { words.append("takes") } else if character == "=" {
                    words.append("becomes a")
                } else if character.isNumber, let last = words.last, last.count == 1 { words[words.count - 1] = last + String(character) } else {
                    words.append(String(character))
                }
            }
            if part.text.hasSuffix("+") { words.append("check") }
            if part.text.hasSuffix("#") { words.append("mate") }
            return words.joined(separator: " ")
        }
        .joined()
    }
}

extension CoachVoice: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in ended() }
    }
}
