/// The server's check of a finished bot game. It refuses a result that is not true with 422, so a debug build checks
/// before it sends.
public struct BotGameCheck: Sendable {
    public enum Problem: Error, Hashable, Sendable {
        case illegalMove(ply: Int)
        /// The game went on after a position that ends it.
        case playedOn(ply: Int)
        /// The position ends the game in another way, or not at all.
        case boardMismatch
        case wrongWinner
        case botResigned
        case timeoutWithoutClock
        /// The side that lost on time had time left.
        case timeLeft
        case tooFewMoves
        case tooManyMoves
        /// Bot games never end this way.
        case notPossible
        case clockCount
        case clockRange(ply: Int)
        case clockIncrease(ply: Int)
    }

    public var startFEN: String
    public var human: Side
    public var clock: ClockSetting?
    /// Time since the server made the game. Without it the server does not believe that the bot lost on time.
    public var elapsed: Milliseconds?

    public init(startFEN: String, human: Side, clock: ClockSetting?, elapsed: Milliseconds? = nil) {
        self.startFEN = startFEN
        self.human = human
        self.clock = clock
        self.elapsed = elapsed
    }

    private static let clockTolerance = 50
    private static let mostTimeAtFlag = 1_000

    public func check(_ completion: BotGameCompletion) throws(Problem) {
        guard var chess = try? Chess(fen: startFEN) else { throw .illegalMove(ply: 0) }
        for (index, uci) in completion.moves.enumerated() {
            if ChessRules.boardEnd(chess) != nil { throw .playedOn(ply: index) }
            guard chess.play(uci: uci) != nil else { throw .illegalMove(ply: index + 1) }
        }
        try checkClocks(completion)

        let winner = completion.result.winner
        let plies = completion.moves.count
        if let end = ChessRules.boardEnd(chess) {
            guard completion.method == end.method else { throw .boardMismatch }
            guard winner == end.winner, winner != nil || completion.result == .draw else { throw .wrongWinner }
            return
        }
        switch completion.method {
        case .checkmate, .stalemate, .threefold, .fiftyMove, .insufficientMaterial:
            throw .boardMismatch
        case .resignation:
            guard winner == human.opposite else { throw winner == human ? .botResigned : .wrongWinner }
        case .timeout, .timeoutVsInsufficient:
            guard let clock else { throw .timeoutWithoutClock }
            let end = ChessRules.timeoutEnd(chess.fen, flagged: chess.turn)
            guard completion.method == end.method else { throw .boardMismatch }
            guard winner == end.winner, winner != nil || completion.result == .draw else { throw .wrongWinner }
            if chess.turn != human, leastBotTime(completion, clock) >= Self.mostTimeAtFlag { throw .timeLeft }
        case .agreement:
            guard plies >= 2 else { throw .tooFewMoves }
            guard completion.result == .draw else { throw .wrongWinner }
        case .aborted:
            guard plies < 2 else { throw .tooManyMoves }
            guard completion.result == .aborted else { throw .wrongWinner }
        case .abandoned:
            throw .notPossible
        }
    }

    private func checkClocks(_ completion: BotGameCompletion) throws(Problem) {
        let clocks = completion.clocksMs
        guard let clock else {
            guard clocks.isEmpty else { throw .clockCount }
            return
        }
        guard !clocks.isEmpty else { return }
        guard clocks.count == completion.moves.count else { throw .clockCount }
        let (initial, increment) = (clock.initialSeconds * 1000, clock.incrementSeconds * 1000)
        for (index, value) in clocks.enumerated() {
            guard (0...(initial + increment * clocks.count)).contains(value) else { throw .clockRange(ply: index + 1) }
            let previous = index >= 2 ? clocks[index - 2] : initial
            guard value <= previous + increment + Self.clockTolerance else { throw .clockIncrease(ply: index + 1) }
        }
    }

    /// The least the bot can have left: it used at most the time since the start that the member did not use.
    private func leastBotTime(_ completion: BotGameCompletion, _ clock: ClockSetting) -> Milliseconds {
        guard let elapsed else { return .max }
        let initial = clock.initialSeconds * 1000
        let first = FEN.sideToMove(startFEN)
        let lastOfHuman = completion.clocksMs.indices.last { ($0 % 2 == 0 ? first : first.opposite) == human }
        let usedByHuman = max(0, initial - (lastOfHuman.map { completion.clocksMs[$0] } ?? initial))
        return initial - max(0, elapsed - usedByHuman)
    }
}
