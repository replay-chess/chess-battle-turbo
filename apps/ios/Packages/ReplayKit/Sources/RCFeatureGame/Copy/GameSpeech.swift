import RCChess
import RCData
import RCRealtime

/// What VoiceOver says when the game changes (docs/native/analysis/03 §15).
enum GameSpeech {
    static let lowTime = "Ten seconds left on your clock."

    /// "knight takes f3, check"
    static func san(_ san: String) -> String {
        let core = san.filter { !"+#!?".contains($0) }
        let end = san.contains("#") ? ", checkmate" : san.contains("+") ? ", check" : ""
        if core == "O-O-O" { return "castles queenside\(end)" }
        if core == "O-O" { return "castles kingside\(end)" }
        guard let m = core.wholeMatch(of: /([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=([QRBN]))?/) else { return core + end }
        let from = "\(m.2 ?? "")\(m.3 ?? "")"
        let piece = m.1.map { [piece($0), from].filter { !$0.isEmpty }.joined(separator: " ") } ?? from
        let words = [piece, m.4 == nil ? "" : "takes", String(m.5)].filter { !$0.isEmpty }.joined(separator: " ")
        return words + (m.6.map { ", promotes to \(Self.piece($0))" } ?? "") + end
    }

    private static func piece(_ letter: Substring) -> String {
        switch letter {
        case "K": "king"
        case "Q": "queen"
        case "R": "rook"
        case "B": "bishop"
        default: "knight"
        }
    }

    static func move(_ san: String, by side: Side, _ seats: Seats) -> String {
        "\(!seats.isSpectator && side == seats.me ? "You" : seats.names[side]): \(Self.san(san))."
    }

    static func ended(_ result: GameCopy.Result) -> String { "Game over. \(result.outcome == .watched ? "" : "\(result.heading). ")\(result.title). \(result.method)." }
}
