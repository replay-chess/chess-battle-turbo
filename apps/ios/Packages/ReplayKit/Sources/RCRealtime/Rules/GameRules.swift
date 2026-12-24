import Foundation
import RCChess

/// The chess rules the open game needs, on top of RCChess. A position is always rebuilt from the start of the game, so
/// repetitions keep their history.
enum GameRules {
    struct Applied {
        var uci: String
        var san: String
        var captured: Bool
        var fen: String
        var turn: Side
        var inCheck: Bool
    }

    /// Plays one more move. Nil when it (or an earlier one) is illegal.
    static func apply(_ uci: String, startFen: String, moves: [String]) -> Applied? {
        guard var board = replay(startFen, moves), let m = board.play(uci: uci) else { return nil }
        cache.store(board, startFen, moves + [m.uci])
        return Applied(
            uci: m.uci, san: m.san, captured: m.isCapture, fen: board.fen, turn: board.turn, inCheck: board.isCheck)
    }

    /// The position after `moves`; an illegal move ends the line early.
    static func fen(startFen: String, moves: [String]) -> String? {
        if let board = cache.board(startFen, moves) { return board.fen }
        guard var board = try? Chess(fen: startFen) else { return nil }
        for uci in moves where board.play(uci: uci) == nil { break }
        return board.fen
    }

    static func parse(_ uci: String) -> (squares: SquarePair, promotion: PieceKind?)? {
        UCIMove(uci).map { (SquarePair(from: $0.from, to: $0.to), $0.promotion) }
    }

    static func kingSquare(fen: String, _ side: Side) -> Square? {
        FEN.pieces(fen).first { $0.value.kind == .king && $0.value.side == side }?.key
    }

    // MARK: Positions of the running game

    private static func replay(_ startFen: String, _ moves: [String]) -> Chess? {
        if let board = cache.board(startFen, moves) { return board }
        guard var board = try? Chess(fen: startFen) else { return nil }
        for uci in moves { guard board.play(uci: uci) != nil else { return nil } }
        cache.store(board, startFen, moves)
        return board
    }

    private static let cache = PositionCache()
}

/// The last few positions, so that a move of a long game does not replay the whole game.
private final class PositionCache: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(startFen: String, moves: [String], board: Chess)] = []

    func board(_ startFen: String, _ moves: [String]) -> Chess? {
        lock.withLock { entries.last { $0.moves == moves && $0.startFen == startFen }?.board }
    }

    func store(_ board: Chess, _ startFen: String, _ moves: [String]) {
        lock.withLock {
            entries.removeAll { $0.moves == moves && $0.startFen == startFen }
            entries.append((startFen, moves, board))
            if entries.count > 8 { entries.removeFirst() }
        }
    }
}
