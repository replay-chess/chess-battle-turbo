/// The coach's hint for a position whose best move is known. The server's hint uses the same words.
public enum HintText {
    /// Level 1: "Look at your rook on f1." Level 2: "Rxf5 wins the loose bishop on f5." Nil when `best` is not legal.
    public static func text(level: Int, position: Chess, best: String) -> String? {
        var next = position
        guard let move = next.play(uci: best) else { return nil }
        if level == 1 { return "Look at your \(move.piece.name) on \(move.from)." }
        return "\(move.san) \(motif(of: move, before: position, after: next) ?? "is the engine’s move here")."
    }

    /// What stands out about a move, or nil.
    static func motif(of move: Move, before: Chess, after: Chess) -> String? {
        if after.isCheckmate { return "is mate" }
        let targets = after.forkTargets(from: move.to)
        if targets.count >= 2, move.piece != .king {
            let kinds = targets.compactMap { after[$0]?.kind }
            let kingFirst = kinds.filter { $0 == .king } + kinds.filter { $0 != .king }
            return "forks \(GameText.list(kingFirst.map { "the \($0.name)" }))"
        }
        if let captured = move.captured, !move.isEnPassant, before.isUndefended(move.to) {
            return "wins the loose \(captured.name) on \(move.to)"
        }
        if let promotion = move.promotion, move.captured == nil { return "promotes to a \(promotion.name)" }
        let gain = before.exchangeGain(move.squares) ?? 0
        if gain > 0 { return "wins \([1: "a pawn", 3: "a piece", 5: "a rook", 9: "the queen"][gain] ?? "material")" }
        if after.isCheck { return "gives check" }
        if let square = after.pinned(by: move.to), let piece = after[square] {
            return "pins the \(piece.kind.name) on \(square)"
        }
        return nil
    }
}
