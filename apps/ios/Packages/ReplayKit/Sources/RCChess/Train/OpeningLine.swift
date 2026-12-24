/// A line of an opening to learn by heart, replayed once.
public struct OpeningLine: Hashable, Sendable {
    /// Shorter lines cannot be drilled.
    public static let minimumPlies = 4

    /// "Italian Game", "Sicilian Defense: Najdorf Variation"
    public let name: String
    public let startFEN: String
    public let moves: [LineMove]
    /// What each move is for; nil where nothing was written.
    public let ideas: [String?]
    /// Shown before the first move.
    public let intro: String
    /// The side the member plays.
    public let side: Side

    /// Nil when a move is not legal or the line is too short.
    public init?(
        name: String, startFEN: String = FEN.initial, moves: [String], ideas: [String?] = [], intro: String = "",
        side: Side
    ) {
        guard moves.count >= Self.minimumPlies, var chess = try? Chess(fen: startFEN) else { return nil }
        var line: [LineMove] = []
        for uci in moves {
            guard let move = LineMove(uci, in: &chess) else { return nil }
            line.append(move)
        }
        self.name = name
        self.startFEN = startFEN
        self.moves = line
        self.ideas = moves.indices.map { ideas.indices.contains($0) && ideas[$0] != "" ? ideas[$0] : nil }
        self.intro = intro
        self.side = side
    }

    /// "Italian Game" → "Italian", for "… but it isn't the Italian."
    public var shortName: String {
        let head = FEN.trimmed(name.prefix { $0 != ":" })
        let ending = head.split(separator: " ").last.map(String.init) ?? ""
        guard ["game", "opening", "defense", "defence"].contains(ending.lowercased()) else { return String(head) }
        let short = FEN.trimmed(head.dropLast(ending.count))
        return short.isEmpty ? String(head) : String(short)
    }

    /// The member makes the move with this index. White has 0, 2, 4 …
    public func isMembersMove(_ ply: Int) -> Bool { (ply % 2 == 0) == (side == .white) }

    public enum Verdict: Hashable, Sendable {
        /// The move of the line.
        case exact
        /// Another move that reaches the position the line reaches here.
        case transposition
        case wrong

        public var isRight: Bool { self != .wrong }
    }

    /// Judges a move made in `fen` where the line plays move `ply`. Nil when the move is not legal.
    func judge(_ uci: String, in fen: String, at ply: Int) -> (verdict: Verdict, played: LineMove)? {
        guard moves.indices.contains(ply), var chess = try? Chess(fen: fen), let played = LineMove(uci, in: &chess)
        else {
            return nil
        }
        let expected = moves[ply]
        if played.move == expected.move { return (.exact, played) }
        return (FEN.positionKey(played.fen) == FEN.positionKey(expected.fen) ? .transposition : .wrong, played)
    }

    /// "1.e4 e5 2.Nf3 Nc6" from moves that start with White's first.
    public static func text(_ sans: [String]) -> String {
        sans.enumerated().map { $0 % 2 == 0 ? "\($0 / 2 + 1).\($1)" : $1 }.joined(separator: " ")
    }
}

/// One run through an opening line. The opponent's moves play by themselves: whenever `wait` is not nil, call
/// `advance(at:)` when that time is over.
public struct OpeningRun: Hashable, Sendable {
    public struct Result: Hashable, Sendable {
        public var mistakes: Int
        public var hintsUsed: Int
        public var time: Milliseconds
        /// Good without a mistake and without a hint, else Hard. A drill never says Again.
        public var grade: RecallGrade { mistakes == 0 && hintsUsed == 0 ? .good : .hard }
    }

    public let line: OpeningLine
    /// Moves of the line on the board.
    public private(set) var ply = 0
    /// The wrong move while it stands on the board.
    public private(set) var wrong: LineMove?
    /// "Bb5 is a fine move, but it isn't the Italian. …" It stays until the member does something.
    public private(set) var notice: String?
    /// The next move is drawn as an arrow.
    public private(set) var showsMove = false
    public private(set) var mistakes = 0
    public private(set) var hintsUsed = 0

    private var fen: String
    private var last: UCIMove?
    /// A hint counts once per move.
    private var hinted: Set<Int> = []
    private let startedAt: Milliseconds
    private var finishedAt: Milliseconds?

    public init(_ line: OpeningLine, at now: Milliseconds) {
        self.line = line
        fen = line.startFEN
        startedAt = now
    }

    public var isComplete: Bool { ply >= line.moves.count }
    public var isMembersTurn: Bool { wrong == nil && !isComplete && line.isMembersMove(ply) }

    /// The member's move. Nil when it does nothing: not the member's turn, or not legal.
    @discardableResult
    public mutating func play(_ uci: String, at now: Milliseconds) -> OpeningLine.Verdict? {
        guard isMembersTurn, let (verdict, played) = line.judge(uci, in: fen, at: ply) else { return nil }
        if verdict.isRight {
            step(to: played, at: now)
            notice = nil
        } else {
            mistakes += 1
            wrong = played
            let idea = line.ideas[ply].map { " \($0)" } ?? ""
            notice = "\(played.san) is a fine move, but it isn't the \(line.shortName).\(idea)"
        }
        return verdict
    }

    public mutating func showMove() {
        guard isMembersTurn else { return }
        showsMove = true
        notice = nil
        if hinted.insert(ply).inserted { hintsUsed += 1 }
    }

    /// Time until `advance(at:)`, or nil when the run waits for the member.
    public var wait: Duration? {
        if wrong != nil { return .milliseconds(600) }
        return isComplete || line.isMembersMove(ply) ? nil : .milliseconds(400)
    }

    /// Takes a wrong move back, or plays the opponent's move.
    public mutating func advance(at now: Milliseconds) {
        if wrong != nil {
            wrong = nil
        } else if !isComplete, !line.isMembersMove(ply) {
            step(to: line.moves[ply], at: now)
        }
    }

    private mutating func step(to move: LineMove, at now: Milliseconds) {
        ply += 1
        fen = move.fen
        last = move.move
        showsMove = false
        if isComplete { finishedAt = now }
    }

    /// Once the line is complete.
    public var result: Result? {
        guard let finishedAt else { return nil }
        let longest = 4 * 3_600_000
        return Result(mistakes: mistakes, hintsUsed: hintsUsed, time: min(max(0, finishedAt - startedAt), longest))
    }

    /// The intro, then what the last move is for.
    public var idea: String { ply == 0 ? line.intro : line.ideas[ply - 1] ?? "" }

    /// The member's moves: done and all, for "2 of 5 White moves".
    public var progress: (done: Int, total: Int) {
        (
            line.moves.indices.prefix(ply).count(where: line.isMembersMove),
            line.moves.indices.count(where: line.isMembersMove)
        )
    }

    /// "2 of 5 White moves"
    public var progressLabel: String {
        "\(progress.done) of \(progress.total) \(line.side.name) \(progress.total == 1 ? "move" : "moves")"
    }

    public var board: ExerciseBoard {
        if let wrong {
            var board = ExerciseBoard(after: wrong)
            board.marks = [wrong.move.from: .wrongFrom, wrong.move.to: .wrongTo]
            return board
        }
        var board = ExerciseBoard(fen: fen, lastMove: last.map(ExerciseBoard.LastMove.init))
        if let chess = try? Chess(fen: fen), chess.isCheck { board.check = chess.king(chess.turn) }
        if showsMove { board.arrow = line.moves[ply].move }
        board.mover = isMembersTurn ? line.side : nil
        return board
    }
}
