/// A key moment of the review: the member looks for the better move.
public struct KeyMoment: Hashable, Sendable {
    /// Ply of the member's move in the game.
    public var ply: Int
    /// "17." or "17…"
    public var moveLabel: String
    public var judgement: Judgement
    public var playedSAN: String
    public var bestUCI: String
    public var bestSAN: String
    /// Every move that counts as right, UCI.
    public var accept: [String]
    /// The engine's line, UCI with spaces between.
    public var line: String

    public init(
        ply: Int, moveLabel: String, judgement: Judgement, playedSAN: String, bestUCI: String, bestSAN: String,
        accept: [String], line: String
    ) {
        self.ply = ply
        self.moveLabel = moveLabel
        self.judgement = judgement
        self.playedSAN = playedSAN
        self.bestUCI = bestUCI
        self.bestSAN = bestSAN
        self.accept = accept
        self.line = line
    }
}

/// One key moment on the screen: ask, tries, the answer, the engine's line.
public struct MomentRun: Hashable, Sendable {
    public enum Phase: Hashable, Sendable {
        case asking
        /// The last try was wrong.
        case tried(LineMove)
        case found(LineMove, isBest: Bool)
        case revealed
        /// The engine's line, after this many of its moves.
        case line(Int)
    }

    /// The raw values are the server's.
    public enum Result: String, Hashable, Sendable {
        case found
        case foundRetry = "found_retry"
        case revealed
    }

    public let moment: KeyMoment
    public private(set) var phase = Phase.asking
    /// The first answer; later ones do not change it.
    public private(set) var result: Result?
    public private(set) var wrongTries = 0

    /// The position before the member's move.
    public let fen: String
    public let mover: Side
    private let number: Int
    private let before: ExerciseBoard
    private let after: ExerciseBoard
    private let lineMoves: [LineMove]

    /// - Parameter result: the answer of an earlier visit; the moment can be tried again.
    public init(_ moment: KeyMoment, in game: GameLine, result: Result? = nil) {
        self.moment = moment
        self.result = result
        let position = min(max(moment.ply, 0), game.fens.count - 1)
        func board(at position: Int) -> ExerciseBoard {
            let last = position > 0 ? game.moves[position - 1].squares : nil
            var board = ExerciseBoard(fen: game.fens[position], lastMove: last.map { .init(from: $0.from, to: $0.to) })
            board.check = game.checks[position]
            return board
        }
        fen = game.fens[position]
        mover = game.mover(of: position)
        number = game.number(of: position)
        before = board(at: position)
        after = board(at: min(position + 1, game.fens.count - 1))
        lineMoves = LineMove.line(from: fen, ChessRules.splitMoves(moment.line))
    }

    public var isAsking: Bool {
        switch phase {
        case .asking, .tried: true
        case .found, .revealed, .line: false
        }
    }

    // MARK: Actions

    /// The member's try. False when it is not possible now. A right move is played, a wrong one goes back.
    @discardableResult
    public mutating func play(_ move: UCIMove) -> Bool {
        guard isAsking, let played = LineMove.line(from: fen, [move.uci]).first else { return false }
        guard moment.accept.contains(where: { $0.lowercased() == move.uci }) else {
            wrongTries += 1
            phase = .tried(played)
            return true
        }
        result = result ?? (wrongTries == 0 ? .found : .foundRetry)
        phase = .found(played, isBest: move.uci == moment.bestUCI.lowercased())
        return true
    }

    /// "Reveal the Answer"
    public mutating func reveal() {
        guard isAsking else { return }
        result = result ?? .revealed
        phase = .revealed
    }

    /// "Show Line". With reduced motion it shows the whole line at once.
    public mutating func showLine(atOnce: Bool = false) {
        if !isAsking { phase = .line(atOnce ? lineMoves.count : 0) }
    }

    /// Time before the next move of the line is played with `advance()`; nil: nothing moves.
    public var wait: Duration? {
        if case .line(let count) = phase, count < lineMoves.count { .milliseconds(600) } else { nil }
    }

    public mutating func advance() {
        if case .line(let count) = phase, count < lineMoves.count { phase = .line(count + 1) }
    }

    // MARK: Board

    /// The marks, arrow and mover. After "Reveal" the played move also wears the badge of its judgement: `playedBadge`.
    public var board: ExerciseBoard {
        var board = before
        switch phase {
        case .asking:
            board.mover = mover
        case .tried(let move):
            board.mover = mover
            board.marks = [move.move.from: .wrongFrom, move.move.to: .wrongTo]
        case .found(let move, let isBest):
            board = ExerciseBoard(after: move)
            board.marks = [move.move.to: .solved]
            if isBest {
                board.badge = .init(kind: .best, square: move.move.to)
            } else {
                board.arrow = UCIMove(moment.bestUCI)
            }
        case .revealed:
            board = after
            board.arrow = UCIMove(moment.bestUCI)
        case .line(let count):
            if count > 0 { board = ExerciseBoard(after: lineMoves[count - 1]) }
        }
        return board
    }

    public var playedBadge: (square: Square, judgement: Judgement)? {
        guard phase == .revealed, let square = after.lastMove?.to else { return nil }
        return (square, moment.judgement)
    }

    /// The position of the game whose score the evaluation bar shows.
    public var evaluatedPosition: Int { phase == .revealed ? moment.ply + 1 : moment.ply }

    /// "Before move 17 · White to move", "You found Qc1", "After 17.b3 · arrow shows Qc1", "Best line · Qc1 Bg4"
    public var caption: String {
        switch phase {
        case .asking, .tried: "Before move \(number) · \(mover.name) to move"
        case .found(let move, _): "You found \(move.san)"
        case .revealed: "After \(moment.moveLabel)\(moment.playedSAN) · arrow shows \(moment.bestSAN)"
        case .line(0): "Best line from move \(number)"
        case .line(let count): "Best line · \(lineMoves.prefix(count).map(\.san).joined(separator: " "))"
        }
    }

    /// "Not quite: Nd5 isn’t the move here. Try again, or reveal the answer."
    public var note: String? {
        switch phase {
        case .tried(let move):
            return "Not quite: \(move.san) isn’t the move here. Try again, or reveal the answer."
        case .found(let move, let isBest):
            let found =
                isBest
                ? "\(moment.bestSAN) is the engine’s move" : "\(move.san) is as good as the engine’s \(moment.bestSAN)"
            return "You found it: \(found). In the game you played \(moment.playedSAN)."
        case .asking, .revealed, .line:
            return nil
        }
    }

    /// "Moment 1 of 3 · Move 17"
    public func header(index: Int, of count: Int) -> String { "Moment \(index + 1) of \(count) · Move \(number)" }
    /// "You played 17.b3 · Inaccuracy"
    public var playedLine: String { "You played \(moment.moveLabel)\(moment.playedSAN) · \(moment.judgement.label)" }

    // MARK: The walk through all moments

    /// Where "Start Review" begins: at the saved moment of a walk that is not finished.
    public static func start(saved: Int?, isCompleted: Bool, count: Int) -> Int {
        guard let saved, !isCompleted, count > 0 else { return 0 }
        return min(max(saved, 0), count - 1)
    }

    /// The first moment without an answer.
    public static func firstOpen(_ results: [Result?]) -> Int? { results.firstIndex { $0 == nil } }
}
