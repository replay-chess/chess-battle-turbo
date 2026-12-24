/// The bot in front of the engine: its replies, the hints and the answer to a draw offer. Used by bot games and by
/// practice. All searches give the whole game, so repetitions count.
public struct BotEngine: Sendable {
    private let engine: any EngineProtocol

    public init(_ engine: any EngineProtocol) { self.engine = engine }

    /// Call before the first search of another game.
    public func newGame() async { await engine.newGame() }

    /// The bot's move, or nil when there is no legal move.
    ///
    /// - Parameters:
    ///   - ref: names the game for the bot's dice: the game's reference, or `practice:<source>`.
    ///   - elo: the bot's strength.
    public func reply(ref: String, startFEN: String, moves: [String], elo: Int?) async throws -> String? {
        let rung = BotLadder.rung(for: elo)
        let lines = try await engine.search(
            EngineSearch(
                startFEN: startFEN, moves: moves, nodes: rung.nodes, moveTime: .seconds(3), multiPV: rung.lines))
        guard let chess = try? ChessRules.replay(startFEN: startFEN, moves: moves).chess else {
            throw EngineError.illegalMoves
        }
        return Self.choose(
            ref: ref, ply: FEN.startPly(startFEN) + moves.count, position: chess, rung: rung, lines: lines)
    }

    /// The best move at full strength, for a hint.
    public func bestMove(startFEN: String, moves: [String]) async throws -> String? {
        try await engine.search(EngineSearch(startFEN: startFEN, moves: moves, moveTime: .milliseconds(300))).first?.uci
    }

    /// Centipawns for the side to move after a short full-strength search; a mate counts as about 100,000.
    public func evaluation(startFEN: String, moves: [String]) async throws -> Int? {
        try await engine.search(EngineSearch(startFEN: startFEN, moves: moves, nodes: 20_000)).first?.score.comparable
    }

    // MARK: Choosing

    /// The move for a rung: the engine's best, another line, or any move, as the dice say. A mate is always played,
    /// and a worse move is never one that lets the opponent mate at once.
    static func choose(ref: String, ply: Int, position: Chess, rung: BotRung, lines: [EngineLine]) -> String? {
        guard let best = lines.first else { return position.legalUCIMoves.first?.uci }
        if case .mate(let moves) = best.score, moves > 0 { return best.uci }
        guard let weakening = rung.weakening else { return best.uci }
        var dice = BotDice(ref: ref, ply: ply)
        let roll = dice.next()
        if roll < weakening.randomShare {
            let moves = position.legalUCIMoves.map(\.uci).filter { !allowsMateInOne(position, $0) }
            return moves.isEmpty ? best.uci : dice.pick(moves)
        }
        if roll < weakening.randomShare + weakening.alternativeShare {
            let others = lines.dropFirst().prefix(3).filter {
                best.score.comparable - $0.score.comparable < weakening.maximumLoss
                    && !allowsMateInOne(position, $0.uci)
            }
            if !others.isEmpty { return dice.pick(Array(others)).uci }
        }
        return best.uci
    }

    /// True when the opponent can mate right after `uci`. A move that is not legal counts as one that does.
    static func allowsMateInOne(_ position: Chess, _ uci: String) -> Bool {
        var next = position
        guard next.play(uci: uci) != nil else { return true }
        return next.hasMateInOne
    }
}

extension EngineScore {
    /// One scale for centipawns and mates: a mate is worth 100,000 less its distance.
    public var comparable: Int {
        switch self {
        case .centipawns(let value): value
        case .mate(let moves): moves > 0 ? 100_000 - moves : -100_000 - moves
        }
    }
}

/// When the bot answers and whether it takes a draw.
public enum BotManners {
    /// A draw can be offered to the bot from the second ply on.
    public static func canOfferDraw(plies: Int) -> Bool { plies >= 2 }

    /// The bot agrees after 60 plies in a level position. `evaluation` nil: it could not judge, so it declines.
    public static func acceptsDraw(plies: Int, evaluation: Int?) -> Bool {
        guard let evaluation else { return false }
        return plies >= 60 && abs(evaluation) < 30
    }

    /// Plies after a declined offer before the next one.
    public static let drawCooldown = 4

    /// Time from the offer to the answer. `random` is from 0 to 1.
    public static func drawAnswerDelay(random: Double) -> Milliseconds {
        Milliseconds((1500 + min(max(random, 0), 1) * 1000).rounded())
    }

    /// Time between the engine's answer and the bot's move. `remaining` is the bot's clock, nil in an untimed game.
    /// With little time left the bot moves fast.
    public static func thinkDelay(random: Double, legalMoves: Int, remaining: Milliseconds?) -> Milliseconds {
        let base = 450 + min(max(random, 0), 1) * 400
        guard let remaining else { return Milliseconds(base.rounded()) }
        let most = min(2000, 0.02 * Double(max(0, remaining)))
        return Milliseconds(min(max(base + (legalMoves > 30 ? 150 : 0), 300), most).rounded())
    }
}
