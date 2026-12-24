/// A game to step through: every position, once. Ply `i` counts from 0 and leads from position `i` to position `i + 1`.
/// The board shows the position after a ply; -1 is the start.
public struct GameLine: Sendable {
    public let startFEN: String
    /// Half-moves before the first position.
    public let startPly: Int
    public let moves: [Move]
    /// Positions 0 to `moves.count`.
    public let fens: [String]
    /// The king in check in each position.
    public let checks: [Square?]
    private let startSide: Side

    /// Plays the moves up to the first that is not legal; what comes before can still be shown.
    /// - Parameter moves: UCI with spaces between.
    public init?(startFEN: String, startPly: Int, moves: String) {
        guard var chess = try? Chess(fen: startFEN) else { return nil }
        func check() -> Square? { chess.isCheck ? chess.king(chess.turn) : nil }
        startSide = chess.turn
        var (played, fens, checks) = ([Move](), [chess.fen], [check()])
        for uci in ChessRules.splitMoves(moves) {
            guard let move = chess.play(uci: uci) else { break }
            played.append(move)
            fens.append(chess.fen)
            checks.append(check())
        }
        self.startFEN = startFEN
        self.startPly = startPly
        self.moves = played
        self.fens = fens
        self.checks = checks
    }

    public func mover(of ply: Int) -> Side { ply % 2 == 0 ? startSide : startSide.opposite }
    /// The full-move number of a ply.
    public func number(of ply: Int) -> Int { (startPly + ply) / 2 + 1 }
    /// "19.Qd2", "19…Bg3"
    public func text(of ply: Int) -> String {
        let san = moves.indices.contains(ply) ? moves[ply].san : ""
        return GameText.numbered(san, ply: startPly + ply + 1)
    }
    /// "After 19.Qd2", "Start position"
    public func positionLabel(after ply: Int) -> String { ply < 0 ? "Start position" : "After \(text(of: ply))" }
    /// The nearest ply there is, from -1.
    public func clamped(_ ply: Int) -> Int { min(max(ply, -1), moves.count - 1) }

    // MARK: Move list

    public struct Cell: Hashable, Sendable, Identifiable {
        public var ply: Int
        public var san: String
        /// "19.Qd2"
        public var text: String
        /// Nil until the move is graded.
        public var judgement: Judgement?
        public var id: Int { ply }
    }

    public struct Row: Hashable, Sendable, Identifiable {
        public var number: Int
        public var white: Cell?
        public var black: Cell?
        public var id: Int { number }
    }

    private func cell(_ ply: Int, _ grades: GameGrades?) -> Cell {
        Cell(ply: ply, san: moves[ply].san, text: text(of: ply), judgement: grades?.judgement(of: ply))
    }

    public func rows(_ grades: GameGrades? = nil) -> [Row] {
        var rows: [Row] = []
        for ply in moves.indices {
            if rows.last?.number != number(of: ply) { rows.append(Row(number: number(of: ply))) }
            if mover(of: ply) == .white {
                rows[rows.count - 1].white = cell(ply, grades)
            } else {
                rows[rows.count - 1].black = cell(ply, grades)
            }
        }
        return rows
    }

    /// The moves around one, for a phone: up to `count`, the current one in the middle where possible.
    public func strip(around ply: Int, count: Int = 7, _ grades: GameGrades? = nil) -> [Cell] {
        let center = min(max(ply, 0), max(moves.count - 1, 0))
        let start = max(0, min(center - count / 2, moves.count - count))
        return (start..<min(start + count, moves.count)).map { cell($0, grades) }
    }
}
