/// The words of an item, from the server.
public struct PuzzleTexts: Hashable, Sendable {
    /// For the first move.
    public var hint: String
    /// For each move of the member; the first one is not used.
    public var stepHints: [String]
    /// The explanation once the item is solved.
    public var correct: String
    /// When the member plays the move of the game again.
    public var gameMoveAgain: String?
    /// The words were checked against the engine.
    public var verified: Bool

    public init(
        hint: String, stepHints: [String] = [], correct: String, gameMoveAgain: String? = nil, verified: Bool = false
    ) {
        self.hint = hint
        self.stepHints = stepHints
        self.correct = correct
        self.gameMoveAgain = gameMoveAgain
        self.verified = verified
    }
}

/// One item of a training session while it is on the screen: a puzzle or a mistake of the member's own games.
///
///     setup → solve → reply → solve → … → graded
///                 ↘ wrong → solve, or solution → graded
///
/// The screen sends what the member does, and starts a timer whenever `wait` is not nil: when it fires, call
/// `advance()`. The member always ends an item by choosing a grade.
public struct PuzzleRun: Hashable, Sendable {
    public enum Phase: Hashable, Sendable {
        /// The opponent's move is about to be played.
        case setup
        case solve
        /// A right move; the opponent's answer comes.
        case reply
        /// The wrong move stands on the board.
        case wrong
        /// The solution plays by itself.
        case solution
        case graded
    }

    public struct WrongMove: Hashable, Sendable {
        public var played: LineMove
        /// The same move as in the member's game.
        public var isGameMove: Bool
    }

    public enum HintStep: Int, Hashable, Sendable {
        case none
        /// The piece to move has a ring.
        case piece
        /// The move is drawn as an arrow.
        case move
    }

    public let puzzle: PreparedPuzzle
    public let texts: PuzzleTexts
    /// The move of the member's own game.
    let gameMove: UCIMove?
    /// `review_position` items name the engine's best when another right move solved them.
    let namesBestMove: Bool

    public private(set) var phase: Phase
    /// Half-moves of the line on the board.
    public private(set) var ply = 0
    public private(set) var hint = HintStep.none
    public private(set) var wrongCount = 0
    /// For the server, at most ten.
    public private(set) var wrongMoves: [String] = []
    /// While `phase` is `.wrong`.
    public private(set) var wrong: WrongMove?
    public private(set) var solutionShown = false
    /// Another right move solved the item.
    public private(set) var accepted: LineMove?

    static let maximumWrongMoves = 10
    /// For a later move when the server sent no words for it.
    static let laterHint = "Find the next move. Check every capture and every check first."

    public init(_ puzzle: PreparedPuzzle, texts: PuzzleTexts, gameMove: String? = nil, namesBestMove: Bool = false) {
        self.puzzle = puzzle
        self.texts = texts
        self.gameMove = gameMove.flatMap { UCIMove(LineMove.normalized($0)) }
        self.namesBestMove = namesBestMove
        phase = puzzle.setup == nil ? .solve : .setup
    }

    public var isMembersTurn: Bool { phase == .solve && ply % 2 == 0 }

    // MARK: Events

    /// The member's move. False when it does nothing: not the member's turn, or not a legal move.
    @discardableResult
    public mutating func play(_ uci: String) -> Bool {
        guard isMembersTurn else { return false }
        switch puzzle.judge(uci, at: ply) {
        case .best:
            ply += 1
            phase = ply >= puzzle.line.count ? .graded : .reply
        case .accepted:
            accepted = puzzle.play(uci, at: ply)
            ply += 1
            phase = .graded
        case .wrong:
            guard let played = puzzle.play(uci, at: ply) else { return false }
            wrong = WrongMove(played: played, isGameMove: ply == 0 && played.move == gameMove)
            wrongCount += 1
            if wrongMoves.count < Self.maximumWrongMoves { wrongMoves.append(played.uci) }
            phase = .wrong
        }
        return true
    }

    /// First the piece, then the move.
    public mutating func showHint() {
        guard phase == .solve, let next = HintStep(rawValue: hint.rawValue + 1) else { return }
        hint = next
    }

    /// Takes the wrong move back.
    public mutating func tryAgain() {
        guard phase == .wrong else { return }
        wrong = nil
        phase = .solve
    }

    public mutating func showSolution() {
        guard [.solve, .wrong, .reply].contains(phase) else { return }
        wrong = nil
        solutionShown = true
        phase = .solution
    }

    /// Time until `advance()`, or nil when the run waits for the member.
    public var wait: Duration? {
        switch phase {
        case .setup: .milliseconds(400)
        case .reply: .milliseconds(450)
        case .solution: .milliseconds(600)
        case .solve, .wrong, .graded: nil
        }
    }

    /// The next move that plays by itself.
    public mutating func advance() {
        switch phase {
        case .setup:
            phase = .solve
        case .reply, .solution:
            ply += 1
            if ply >= puzzle.line.count { phase = .graded } else if phase == .reply { phase = .solve }
        case .solve, .wrong, .graded:
            break
        }
    }

    // MARK: Results

    public var record: SolveRecord {
        SolveRecord(
            shown: solutionShown, wrongs: wrongCount, hints: hint.rawValue,
            solvedWithOtherMove: accepted != nil && namesBestMove)
    }

    /// The line under the grade buttons.
    public var gradeNote: String { record.note(bestSAN: puzzle.line.first?.san) }

    /// The member played a move or saw the solution. Until then nothing on the screen may name the best move or its
    /// value.
    public var hasTried: Bool { phase == .graded || ply > 0 || wrongCount > 0 || solutionShown }

    /// "· streak reset"
    public var showsStreakReset: Bool { phase == .wrong || (phase == .graded && record.failed) }
}
