/// A hint in a bot game: first the piece, then the move.
public struct BotHint: Hashable, Sendable {
    /// 1 names the piece, 2 the move.
    public var level: Int
    /// "Hint 1 of 2: look at your knight."
    public var text: String
    /// The move to draw as an arrow; only at level 2.
    public var arrow: UCIMove?

    /// Nil when `best` is not a legal move of the position.
    public init?(level: Int, position: Chess, best: String) {
        guard let move = UCIMove(best), let piece = position[move.from] else { return nil }
        self.level = level
        if level == 1 {
            text = "Hint 1 of 2: look at your \(piece.kind == .pawn ? "pawn on \(move.from)" : piece.kind.name)."
            return
        }
        var position = position
        guard let played = position.play(move) else { return nil }
        let words =
            switch played.castling {
            case .kingside: "castle short, O-O"
            case .queenside: "castle long, O-O-O"
            case nil: "play \(played.san)"
            }
        text = "Hint 2 of 2: \(words)."
        arrow = move
    }

    /// How far the hints went for one position. Another position starts again.
    struct Progress: Hashable, Sendable {
        var key: String
        var level: Int

        /// The level to show next; nil when both were shown.
        static func next(_ progress: Progress?, fen: String) -> Int? {
            guard let progress, progress.key == FEN.positionKey(fen) else { return 1 }
            return progress.level >= 2 ? nil : progress.level + 1
        }

        static func advanced(_ progress: Progress?, fen: String, to level: Int) -> Progress {
            let key = FEN.positionKey(fen)
            return Progress(key: key, level: progress?.key == key ? max(progress?.level ?? 0, level) : level)
        }
    }
}
