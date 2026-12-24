import CRCEngine
import RCChess

/// The blocking C engine. `ChessEngine` calls `newGame` and `search` on one thread; `stop` comes from any thread.
protocol EngineCore: AnyObject, Sendable {
    func newGame()
    func search(_ search: EngineSearch) throws(EngineError) -> [EngineLine]
    /// Ends the search that runs now; a search that starts later is not affected.
    func stop()
}

/// Our engine (packages/native-engine). It frees its memory with the last reference, so a search that hangs keeps it.
final class ChalCore: EngineCore {
    // The C side has its own locks: every call is safe from any thread.
    nonisolated(unsafe) private let engine: OpaquePointer

    static let hashMegabytes: Int32 = 16

    /// Nil when there is no memory.
    init?() {
        guard let engine = rc_engine_new(Self.hashMegabytes) else { return nil }
        self.engine = engine
    }

    deinit { rc_engine_free(engine) }

    func newGame() { rc_engine_new_game(engine) }
    func stop() { rc_engine_stop(engine) }

    func search(_ search: EngineSearch) throws(EngineError) -> [EngineLine] {
        let milliseconds = search.moveTime.map { max(1, ($0 / .milliseconds(1)).rounded(.up)) } ?? 0
        guard let time = Int32(exactly: milliseconds), let lines = Int32(exactly: search.multiPV) else {
            throw .invalidArgument
        }
        var found = [rc_line](repeating: rc_line(), count: 4)
        let count = rc_engine_search(
            engine, search.startFEN, search.moves.joined(separator: " "), search.nodes ?? 0, time, lines, &found)
        switch Int(count) {
        case 0...4: return found.prefix(Int(count)).map(EngineLine.init)
        case RC_ERR_FEN: throw .invalidPosition
        case RC_ERR_MOVES: throw .illegalMoves
        default: throw .invalidArgument
        }
    }
}

extension EngineLine {
    init(_ line: rc_line) {
        let uci = withUnsafeBytes(of: line.uci) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        let score = line.has_mate != 0 ? EngineScore.mate(Int(line.mate)) : .centipawns(Int(line.cp))
        self.init(uci: uci, score: score, depth: Int(line.depth))
    }
}
