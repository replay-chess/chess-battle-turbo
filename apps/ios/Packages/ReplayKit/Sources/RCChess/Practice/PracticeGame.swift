/// An untimed game from a position against the engine. Moves can be taken back as often as the member likes.
public struct PracticeGame: Sendable {
    public let startFEN: String
    /// The member's side.
    public let human: Side
    public private(set) var chess: Chess
    public private(set) var moves: [Move] = []
    private let startPly: Int

    /// Nil when the position is not legal.
    public init?(startFEN: String, human: Side) {
        guard let chess = try? Chess(fen: startFEN) else { return nil }
        self.startFEN = startFEN
        self.human = human
        self.chess = chess
        startPly = FEN.startPly(startFEN)
    }

    public var isEnginesTurn: Bool { end == nil && chess.turn != human }
    /// The end on the board, or nil.
    public var end: ChessRules.BoardEnd? { ChessRules.boardEnd(chess) }

    /// Plays a legal move for the side to move.
    @discardableResult
    public mutating func play(_ move: UCIMove) -> Move? {
        guard let played = chess.play(move) else { return nil }
        moves.append(played)
        return played
    }

    /// Moves that "Take Back" removes: yours and the engine's reply, or only yours while the engine thinks. The
    /// engine's first move stays when it began.
    private var movesToTakeBack: Int {
        guard let last = moves.last else { return 0 }
        let mostRemovable = moves.count - (moves[0].side == human ? 0 : 1)
        return min(last.side == human ? 1 : 2, mostRemovable)
    }

    public var canTakeBack: Bool { movesToTakeBack > 0 }

    public mutating func takeBack() {
        let count = movesToTakeBack
        for _ in 0..<count { _ = chess.undo() }
        moves.removeLast(count)
    }

    // MARK: Positions

    public struct Position: Hashable, Sendable {
        public var fen: String
        public var turn: Side
        public var lastMove: ExerciseBoard.LastMove?
        /// The king in check.
        public var check: Square?
        /// "12.Ba4", the move that led here; nil at the start.
        public var label: String?
    }

    /// The position after a number of moves, 0 to `moves.count`.
    public func position(after count: Int) -> Position {
        var chess = chess
        let count = min(max(count, 0), moves.count)
        for _ in count..<moves.count { _ = chess.undo() }
        let last = count == 0 ? nil : moves[count - 1]
        return Position(
            fen: chess.fen, turn: chess.turn, lastMove: last.map { .init(from: $0.from, to: $0.to) },
            check: chess.isCheck ? chess.king(chess.turn) : nil, label: last.map { _ in label(count - 1) })
    }

    /// "12.Ba4", "12…Rb8": every move played.
    public var labels: [String] { moves.indices.map(label) }

    private func label(_ index: Int) -> String { GameText.numbered(moves[index].san, ply: startPly + index + 1) }

    /// "Checkmate · you won"
    public var endText: String? {
        guard let end else { return nil }
        switch end.method {
        case .checkmate: return end.winner == human ? "Checkmate · you won" : "Checkmate · the engine won"
        case .stalemate: return "Stalemate · draw"
        case .insufficientMaterial: return "Insufficient material · draw"
        case .threefold: return "Threefold repetition · draw"
        case .fiftyMove: return "Fifty-move rule · draw"
        default: return nil
        }
    }

    // MARK: Saving

    /// A game on this device, to go on with later.
    public struct Saved: Codable, Hashable, Sendable {
        public var startFen: String
        public var moves: [String]
    }

    private static let mostSavedMoves = 400

    /// Nil: there is nothing to keep; remove what was saved.
    public var saved: Saved? {
        moves.isEmpty || moves.count > Self.mostSavedMoves ? nil : Saved(startFen: startFEN, moves: moves.map(\.uci))
    }

    /// Goes on with a saved game. False when it started from another position or its moves are not legal.
    @discardableResult
    public mutating func restore(_ saved: Saved) -> Bool {
        guard saved.startFen == startFEN, saved.moves.count <= Self.mostSavedMoves,
            var game = PracticeGame(startFEN: startFEN, human: human),
            saved.moves.allSatisfy({ UCIMove($0).flatMap { game.play($0) } != nil })
        else { return false }
        self = game
        return true
    }
}
