package tech.playchess.replaychess.core.chess.bot

import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.Wing
import kotlin.math.max

/** An arrow on the board. */
data class HintArrow(val from: Square, val to: Square)

/** A hint of a bot game: level 1 names the piece, level 2 names the move and draws it. */
data class HintView(val level: Int, val text: String, val arrow: HintArrow?)

/** Which level was shown for which position; another position starts again at level 1. */
data class HintProgress(val key: String, val level: Int) {
    fun shown(fen: String, level: Int): HintProgress {
        val key = Hints.positionKey(fen)
        return HintProgress(key, if (this.key == key) max(this.level, level) else level)
    }
}

object Hints {
    /** The colour of the hint arrow. */
    const val ARROW_COLOR = 0xFF0369A1

    /** A hint is the best move of a short search at full strength. */
    const val SEARCH_MILLIS = 300

    /** The first four fields of the FEN. */
    fun positionKey(fen: String): String = fen.split(' ').take(4).joinToString(" ")

    /** 1, then 2, then null: both were shown for this position. */
    fun nextLevel(progress: HintProgress?, fen: String): Int? = when {
        progress == null || progress.key != positionKey(fen) || progress.level == 0 -> 1
        progress.level == 1 -> 2
        else -> null
    }

    /** Null when [bestUci] does not fit the position. */
    fun view(level: Int, fen: String, bestUci: String): HintView? {
        val best = UciMove.parse(bestUci) ?: return null
        val chess = Chess(fen)
        val piece = chess[best.from] ?: return null
        if (level == 1) {
            val name = if (piece.kind == PieceKind.PAWN) "pawn on ${best.from}" else piece.kind.label
            return HintView(level, "Hint 1 of 2: look at your $name.", null)
        }
        val move = chess.play(best) ?: return null
        val words = when (move.castling) {
            Wing.KINGSIDE -> "castle short, O-O"
            Wing.QUEENSIDE -> "castle long, O-O-O"
            null -> "play ${move.san}"
        }
        return HintView(level, "Hint 2 of 2: $words.", HintArrow(best.from, best.to))
    }
}

/** The best moves already searched, by position, so that level 2 needs no second search. */
class HintCache {
    private val moves = HashMap<String, String>()

    operator fun get(fen: String): String? = moves[Hints.positionKey(fen)]

    operator fun set(fen: String, uci: String) {
        if (moves.size > MAX) moves.clear()
        moves[Hints.positionKey(fen)] = uci
    }

    private companion object {
        const val MAX = 64
    }
}
