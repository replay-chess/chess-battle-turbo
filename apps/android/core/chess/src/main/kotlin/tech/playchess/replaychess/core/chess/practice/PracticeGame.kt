package tech.playchess.replaychess.core.chess.practice

import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.chessOrNull

/**
 * An untimed, unrated game against the engine from any position, with take-back. It never changes: every function gives the next
 * game. The whole line is kept, so threefold repetition counts from the start position.
 */
data class PracticeGame(val line: GameLine, val human: Side) {
    /** The engine made the first move, or will make it. */
    val isEngineFirst: Boolean get() = (line.moves.firstOrNull()?.side ?: line.turn) != human

    val end: GameEnd? get() = line.end

    val isHumanTurn: Boolean get() = end == null && line.turn == human

    val isEngineTurn: Boolean get() = end == null && line.turn != human

    /** "1.e4", "1…e5", "2.Qh5". */
    val labels: List<String> get() = line.sans.mapIndexed { index, san -> MoveText.numbered(line.startPly + index + 1, san) }

    /** "Checkmate · you won"; null while the game goes on. */
    val resultText: String?
        get() = end?.let {
            when (it.method) {
                EndMethod.CHECKMATE -> if (it.winner == human) "Checkmate · you won" else "Checkmate · the engine won"
                EndMethod.STALEMATE -> "Stalemate · draw"
                EndMethod.INSUFFICIENT_MATERIAL -> "Insufficient material · draw"
                EndMethod.THREEFOLD -> "Threefold repetition · draw"
                EndMethod.FIFTY_MOVE -> "Fifty-move rule · draw"
                else -> null
            }
        }

    /** Null when the move is not legal. */
    fun play(uci: String): PracticeGame? = line.play(uci)?.let { copy(line = it) }

    /** How many moves [takeBack] removes: yours and the engine's answer, or only yours while the engine thinks. */
    private val lastTurn: Int
        get() {
            val size = line.size
            val wanted = if (line.lastMove?.side == human) 1 else 2
            // The first move of the engine belongs to the position that the player started from.
            return minOf(wanted, if (isEngineFirst) size - 1 else size).coerceAtLeast(0)
        }

    val canTakeBack: Boolean get() = lastTurn > 0

    fun takeBack(): PracticeGame = if (canTakeBack) copy(line = line.takeBack(lastTurn)) else this

    fun reset(): PracticeGame = if (line.size == 0) this else copy(line = line.prefix(0))

    /** To keep the game on the device while the player is away; null when there is nothing to keep. */
    fun save(): String? =
        if (line.size in 1..MAX_SAVED_MOVES) Json.encodeToString(Saved.serializer(), Saved(line.startFen, line.ucis)) else null

    @Serializable
    private data class Saved(val startFen: String, val moves: List<String>)

    companion object {
        const val MAX_SAVED_MOVES = 400

        /** Null when [startFen] is not a position. */
        fun start(startFen: String, human: Side): PracticeGame? =
            if (chessOrNull(startFen) == null) null else PracticeGame(GameLine.start(startFen), human)

        /** The game of [save]; null when it is another start position or cannot be played again. */
        fun restore(saved: String, startFen: String, human: Side): PracticeGame? {
            val game = try {
                Json.decodeFromString(Saved.serializer(), saved)
            } catch (_: SerializationException) {
                return null
            }
            if (game.startFen != startFen || game.moves.size > MAX_SAVED_MOVES) return null
            return GameLine.replay(startFen, game.moves).lineOrNull?.let { PracticeGame(it, human) }
        }
    }
}
