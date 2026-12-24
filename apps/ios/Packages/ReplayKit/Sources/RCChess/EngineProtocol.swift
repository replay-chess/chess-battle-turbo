import Foundation

/// One request to the chess engine. The whole game is always given: the engine needs it to see repetitions.
public struct EngineSearch: Hashable, Sendable {
    public var startFEN: String
    /// Moves from `startFEN` in UCI form ("e2e4", "e7e8q").
    public var moves: [String]
    /// Node limit. A node limit alone gives the same answer on every device. Nil = no limit.
    public var nodes: UInt64?
    /// Time limit. Nil = no limit. At least one of the two limits must be set.
    public var moveTime: Duration?
    /// Lines wanted, 1 to 4.
    public var multiPV: Int

    public init(startFEN: String, moves: [String] = [], nodes: UInt64? = nil, moveTime: Duration? = nil, multiPV: Int = 1) {
        self.startFEN = startFEN
        self.moves = moves
        self.nodes = nodes
        self.moveTime = moveTime
        self.multiPV = multiPV
    }
}

/// A score from the side to move's point of view.
public enum EngineScore: Hashable, Sendable {
    /// Centipawns on the scale of the web's Stockfish.
    case centipawns(Int)
    /// Moves to mate: 3 = mates in 3, -2 = is mated in 2.
    case mate(Int)
}

/// One line of an engine answer, best first.
public struct EngineLine: Hashable, Sendable {
    /// The first move, UCI. Castling is the king's move ("e1g1").
    public var uci: String
    public var score: EngineScore
    /// Depth in half-moves. 0 = the budget was too small to search.
    public var depth: Int

    public init(uci: String, score: EngineScore, depth: Int) {
        self.uci = uci
        self.score = score
        self.depth = depth
    }
}

public enum EngineError: Error, Hashable, Sendable {
    /// There is no engine on this device (no memory, or a build without one).
    case unavailable
    case invalidArgument
    case invalidPosition
    case illegalMoves
    /// The engine did not answer in time and was replaced.
    case timedOut
}

/// The on-device engine. One search runs at a time; a second one waits. Cancelling the task stops the search and throws
/// `CancellationError`.
public protocol EngineProtocol: Sendable {
    /// Forget the previous game. Call it before the first search of another game.
    func newGame() async
    /// The best lines, best first. Empty when there is no legal move.
    func search(_ search: EngineSearch) async throws -> [EngineLine]
    /// End the running search early; it returns its best lines so far. Safe from any thread.
    func stop()
    /// A screen that uses the engine holds the lease. The engine keeps its memory while there is one, and for a minute
    /// after the last.
    func lease() -> EngineLease
}

extension EngineProtocol {
    public func lease() -> EngineLease { EngineLease {} }
}

/// Ends when it is released.
public final class EngineLease: Sendable {
    private let onEnd: @Sendable () -> Void

    public init(onEnd: @escaping @Sendable () -> Void) { self.onEnd = onEnd }

    deinit { onEnd() }
}
