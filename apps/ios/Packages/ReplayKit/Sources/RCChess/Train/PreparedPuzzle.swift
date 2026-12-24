/// One move of a line with the position after it.
public struct LineMove: Hashable, Sendable {
    public var move: UCIMove
    public var san: String
    /// The position after the move.
    public var fen: String
    /// The king that the move puts in check.
    public var check: Square?

    public var uci: String { move.uci }

    /// Plays `uci` in `chess`. Nil, and nothing changes, when it is not legal or a promotion has no piece.
    init?(_ uci: String, in chess: inout Chess) {
        guard let played = chess.play(uci: Self.normalized(uci)) else { return nil }
        self.init(played, in: chess)
    }

    /// `played` was the last move of `chess`.
    init(_ played: Move, in chess: Chess) {
        move = played.squares
        san = played.san
        fen = chess.fen
        check = chess.isCheck ? chess.king(chess.turn) : nil
    }

    /// Plays a line up to its first move that is not legal.
    static func line(from fen: String, _ moves: [String]) -> [LineMove] {
        guard var chess = try? Chess(fen: fen) else { return [] }
        var line: [LineMove] = []
        for uci in moves {
            guard let move = LineMove(uci, in: &chess) else { break }
            line.append(move)
        }
        return line
    }

    static func normalized(_ uci: String) -> String {
        String(FEN.trimmed(uci)).lowercased()
    }
}

/// A puzzle or a bank card, replayed once so that each move is judged at once and without a network.
public struct PreparedPuzzle: Hashable, Sendable {
    public enum Verdict: Hashable, Sendable {
        /// The stored move.
        case best
        /// Another right move. It solves the item.
        case accepted
        case wrong
    }

    /// Before the opponent's move.
    public let startFEN: String
    /// The opponent's move that leads to the task, played by itself.
    public let setup: LineMove?
    /// The position to solve.
    public let baseFEN: String
    /// Move, reply, move … from `baseFEN`.
    public let line: [LineMove]
    /// Right first moves besides the stored one.
    let accepted: Set<UCIMove>
    /// Plies of `line` whose stored move mates: any other mate is right there too.
    let matePlies: Set<Int>
    /// The member's side.
    public let side: Side

    /// Nil when the item is broken: an unreadable position, or a move that is not legal. Skip such an item.
    public init?(fen: String, setup: [String] = [], solution: [String], accept: [String] = []) {
        guard var chess = try? Chess(fen: fen) else { return nil }
        startFEN = fen
        if let first = setup.first {
            guard let move = LineMove(first, in: &chess) else { return nil }
            self.setup = move
            baseFEN = move.fen
        } else {
            self.setup = nil
            baseFEN = fen
        }
        side = chess.turn
        let base = chess

        var line: [LineMove] = []
        var matePlies: Set<Int> = []
        for uci in solution {
            guard let move = LineMove(uci, in: &chess) else { return nil }
            if line.count % 2 == 0, chess.isCheckmate { matePlies.insert(line.count) }
            line.append(move)
        }
        guard let best = line.first else { return nil }
        self.line = line
        self.matePlies = matePlies
        accepted = Set(
            accept.compactMap { uci in
                var chess = base
                return LineMove(uci, in: &chess)?.move
            }
        ).subtracting([best.move])
    }

    /// The member's move at `ply` of the line, an even number.
    public func judge(_ uci: String, at ply: Int) -> Verdict {
        guard line.indices.contains(ply), let move = UCIMove(LineMove.normalized(uci)) else { return .wrong }
        if move == line[ply].move { return .best }
        if ply == 0, accepted.contains(move) { return .accepted }
        if matePlies.contains(ply), var chess = try? Chess(fen: fen(at: ply)), chess.play(move) != nil,
            chess.isCheckmate
        {
            return .accepted
        }
        return .wrong
    }

    /// The position before ply `ply` of the line.
    public func fen(at ply: Int) -> String { ply <= 0 ? baseFEN : line[min(ply, line.count) - 1].fen }

    /// The move that led to `fen(at:)`.
    public func lastMove(at ply: Int) -> LineMove? { ply <= 0 ? setup : line[min(ply, line.count) - 1] }

    func play(_ uci: String, at ply: Int) -> LineMove? {
        guard var chess = try? Chess(fen: fen(at: ply)) else { return nil }
        return LineMove(uci, in: &chess)
    }
}
