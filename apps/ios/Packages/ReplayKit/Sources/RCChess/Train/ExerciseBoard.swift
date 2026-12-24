/// Everything the board of an exercise shows. The web's colours are in brackets.
public struct ExerciseBoard: Hashable, Sendable {
    public enum Mark: Hashable, Sendable {
        /// Where the wrong move came from [rgba(210,120,110,0.45)].
        case wrongFrom
        /// Where it went [rgba(210,120,110,0.55)].
        case wrongTo
        /// The right move [rgba(110,187,140,0.5)].
        case solved
        /// The last move of a solution that was shown [rgba(120,160,210,0.45)].
        case shown
    }

    /// The corner of a square.
    public struct Badge: Hashable, Sendable {
        public enum Kind: Hashable, Sendable { case best, good }
        public var kind: Kind
        public var square: Square
    }

    public struct LastMove: Hashable, Sendable {
        public var from: Square
        public var to: Square

        public init(from: Square, to: Square) {
            self.from = from
            self.to = to
        }

        init(_ move: UCIMove) { self.init(from: move.from, to: move.to) }
    }

    public var fen: String
    public var lastMove: LastMove?
    /// The king in check.
    public var check: Square?
    public var marks: [Square: Mark] = [:]
    /// The piece of a hint [rgba(3,105,161,0.9)].
    public var ring: Square?
    /// The move of a hint [#0369a1].
    public var arrow: UCIMove?
    public var badge: Badge?
    /// The side that may move now. Nil: the board takes no moves.
    public var mover: Side?

    /// The board after `move`.
    init(after move: LineMove) {
        fen = move.fen
        lastMove = LastMove(move.move)
        check = move.check
    }

    init(fen: String, lastMove: LastMove? = nil) {
        self.fen = fen
        self.lastMove = lastMove
    }
}

/// The coach's line next to a board.
public struct ExerciseNote: Hashable, Sendable {
    public enum Tone: Hashable, Sendable { case neutral, good, bad }

    public var text: String
    public var tone: Tone
    /// Show the "verified" tag.
    public var verified: Bool

    public init(_ text: String, tone: Tone = .neutral, verified: Bool = false) {
        self.text = text
        self.tone = tone
        self.verified = verified
    }
}

extension PuzzleRun {
    /// - Parameter lastMove: the last move before the item's position, when the item knows it.
    public func board(lastMove: ExerciseBoard.LastMove? = nil) -> ExerciseBoard {
        if phase == .setup { return ExerciseBoard(fen: puzzle.startFEN, lastMove: lastMove) }
        if let wrong {
            var board = ExerciseBoard(after: wrong.played)
            board.marks = [wrong.played.move.from: .wrongFrom, wrong.played.move.to: .wrongTo]
            return board
        }
        if let accepted {
            var board = ExerciseBoard(after: accepted)
            board.marks = [accepted.move.to: .solved]
            board.badge = .init(kind: .good, square: accepted.move.to)
            return board
        }
        let last = puzzle.lastMove(at: ply)
        var board = last.map(ExerciseBoard.init(after:)) ?? ExerciseBoard(fen: puzzle.baseFEN, lastMove: lastMove)
        if phase == .graded, let square = last?.move.to {
            board.marks = [square: solutionShown ? .shown : .solved]
            if !solutionShown { board.badge = .init(kind: .best, square: square) }
        }
        if phase == .solve {
            let expected = puzzle.line[ply].move
            if hint != .none { board.ring = expected.from }
            if hint == .move { board.arrow = expected }
        }
        board.mover = isMembersTurn ? puzzle.side : nil
        return board
    }

    /// "White to move", "Correct."
    public var status: String {
        switch phase {
        case .setup: "Watch the last move…"
        case .solve: "\(ply > 0 ? "Keep going: " : "")\(puzzle.side.name) to move"
        case .reply: "Good. \(puzzle.side.opposite.name) replies…"
        case .wrong: "Not quite."
        case .solution: "Here is the solution"
        case .graded: solutionShown ? "Solution shown" : "Correct."
        }
    }

    public var note: ExerciseNote? {
        switch phase {
        case .setup, .reply:
            return nil
        case .solution:
            return ExerciseNote(texts.correct, verified: texts.verified)
        case .graded:
            return ExerciseNote(texts.correct, tone: solutionShown ? .neutral : .good, verified: texts.verified)
        case .wrong:
            if wrong?.isGameMove == true, let words = texts.gameMoveAgain {
                return ExerciseNote(words, tone: .bad, verified: texts.verified)
            }
            return ExerciseNote("Not the move. \(hintWords.text)", tone: .bad)
        case .solve:
            guard hint != .none else { return nil }
            let words = hintWords
            return ExerciseNote(
                hint == .move ? "\(words.text) The arrow shows the move." : words.text, verified: words.verified)
        }
    }

    /// The hint for the move on the board now. Without words for a later move it names no piece, and is not verified.
    var hintWords: (text: String, verified: Bool) {
        let step = ply / 2
        if step == 0 { return (texts.hint, texts.verified) }
        guard texts.stepHints.indices.contains(step), !texts.stepHints[step].isEmpty else {
            return (Self.laterHint, false)
        }
        return (texts.stepHints[step], true)
    }

    /// "Hint used · counts as Hard"
    public var hintNote: String? { hint == .none ? nil : "Hint used · counts as Hard" }

    /// The hint button: "Hint", then "Show Arrow", then "Hint Used".
    public var hintButton: (label: String, isEnabled: Bool) {
        let label =
            switch hint {
            case .none: "Hint"
            case .piece: "Show Arrow"
            case .move: "Hint Used"
            }
        return (label, hint != .move && isMembersTurn)
    }
}
