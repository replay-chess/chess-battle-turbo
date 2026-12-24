package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.Side
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.floor

/**
 * An evaluation as the server stores it. [code] is centipawns up to ±9999, or ±(30000 − n) for a mate in n moves; the sign tells
 * who is better. Stored values are from White's side.
 */
@JvmInline
value class StoredEval(val code: Int) {
    val isValid: Boolean get() = abs(code) <= MAX_CENTIPAWNS || abs(code) in MATE_FROM..MATE

    /** 0 is checkmate on the board; null for centipawns. */
    val mateIn: Int? get() = if (abs(code) >= MATE_FROM && code != NO_SECOND) MATE - abs(code) else null

    /** The same evaluation from the side of [side]. */
    fun from(side: Side): StoredEval = if (side == Side.WHITE) this else StoredEval(-code)

    /** The chances in percent, from 2.46 to 97.54, of the side whose view this is. */
    val winPercent: Double get() = 50 + 50 * (2 / (1 + exp(-WIN_FACTOR * cappedCentipawns)) - 1)

    private val cappedCentipawns: Int
        get() = if (mateIn != null) (if (code > 0) WIN_CAP else -WIN_CAP) else code.coerceIn(-WIN_CAP, WIN_CAP)

    /** White's part of the evaluation bar, from 0 to 100. */
    val barPercent: Double get() = floor(winPercent * 10 + 0.5) / 10

    /** "White is better"; for White's view only. */
    val words: String
        get() = when {
            mateIn == 0 -> "Checkmate"
            code > 250 -> "White is winning"
            code > 80 -> "White is better"
            code < -250 -> "Black is winning"
            code < -80 -> "Black is better"
            else -> "About level"
        }

    /** "+0.4", "−1.3", "M3", "−M3" for a stored value, seen by [viewer]. */
    fun score(viewer: Side): String {
        val mine = from(viewer)
        val mate = mine.mateIn
        if (mate != null) return if (mine.code > 0) "M$mate" else "−M$mate"
        val pawns = BigDecimal(abs(mine.code) / 100.0).setScale(1, RoundingMode.HALF_UP).toPlainString()
        return if (mine.code >= 0) "+$pawns" else "−$pawns"
    }

    companion object {
        private const val MATE = 30_000
        private const val MATE_FROM = 29_000
        private const val MAX_CENTIPAWNS = 9_999
        private const val WIN_CAP = 1_000
        private const val WIN_FACTOR = 0.00368208

        /** The server's mark for a position with a single legal move; it is no evaluation. */
        const val NO_SECOND = 32_767

        /** The longest mate the format holds. */
        const val MAX_MATE = MATE - MATE_FROM

        /** The stored form of [centipawns] from White's side. */
        fun centipawns(centipawns: Int): StoredEval = StoredEval(centipawns.coerceIn(-MAX_CENTIPAWNS, MAX_CENTIPAWNS))

        fun mate(winner: Side, moves: Int): StoredEval {
            require(moves in 0..MAX_MATE) { "mate in $moves" }
            return StoredEval(if (winner == Side.WHITE) MATE - moves else moves - MATE)
        }

        /** The stored form of an engine's answer, which is from the view of [toMove]. [mateIn] below 0: [toMove] gets mated. */
        fun ofEngine(centipawns: Int, mateIn: Int?, toMove: Side): StoredEval = when {
            mateIn == null -> centipawns(if (toMove == Side.WHITE) centipawns else -centipawns)
            mateIn > 0 -> mate(toMove, mateIn)
            else -> mate(toMove.opposite, -mateIn)
        }
    }
}
