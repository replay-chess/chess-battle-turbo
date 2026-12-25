package tech.playchess.replaychess.core.chess.bot

import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.rules.GameLine

/**
 * What a bot game or a practice game asks the engine for. Every question sends the start position and all moves, so the engine sees repetitions.
 * Cancel the coroutine to stop the search. An [tech.playchess.replaychess.core.chess.engine.EngineException] goes to the
 * caller: a bot game then plays [firstLegalMove], a hint says that it is not available, a draw offer is declined.
 *
 * @param seed the reference of the game, or [BotEngine.practiceSeed]: it decides the bot's random choices
 */
class BotPlayer(private val engine: EngineHost, private val seed: String, private val ladder: Ladder = Ladder.native) {
    /** The bot's move in UCI at strength [elo]; "" when there is none. */
    suspend fun move(line: GameLine, elo: Int): String {
        val rung = ladder.rung(elo)
        val lines = engine.search(request(line).copy(nodes = rung.nodes, lines = rung.multiPv))
        return BotEngine.chooseMove(seed, line.ply, line.fen, rung.weaken, lines)
    }

    /** The best move for a hint, or null when there is no legal move. */
    suspend fun bestMove(line: GameLine): String? =
        engine.search(request(line).copy(timeLimitMillis = Hints.SEARCH_MILLIS)).firstOrNull()?.uci

    /** The value of the position for the side to move, to answer a draw offer. */
    suspend fun evaluate(line: GameLine): Int? =
        engine.search(request(line).copy(nodes = DRAW_NODES)).firstOrNull()?.let(BotEngine::score)

    private fun request(line: GameLine) = EngineRequest(line.startFen, line.ucis, game = "$seed ${line.startFen}")

    companion object {
        private const val DRAW_NODES = 20_000L

        /** What the bot plays when the engine gives nothing usable; null when the game is over. */
        fun firstLegalMove(line: GameLine): String? = line.toChess().legalUciMoves().firstOrNull()?.uci
    }
}
