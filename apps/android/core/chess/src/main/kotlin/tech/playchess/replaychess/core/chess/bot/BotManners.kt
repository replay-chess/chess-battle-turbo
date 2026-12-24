package tech.playchess.replaychess.core.chess.bot

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** When the bot moves and what it says to a draw offer. `random` is a number from 0 to 1. */
object BotManners {
    /** The bot accepts a draw from this many plies on, when the position is closer to level than [DRAW_MAX_CENTIPAWNS]. */
    private const val DRAW_MIN_PLIES = 60
    private const val DRAW_MAX_CENTIPAWNS = 30
    private const val OFFER_MIN_PLIES = 2

    /** After a refused offer the player may offer again this many plies later. */
    const val DRAW_COOLDOWN_PLIES = 4

    fun canOfferDraw(plies: Int): Boolean = plies >= OFFER_MIN_PLIES

    /** [centipawns] is null when the engine gave no answer: then the bot declines. */
    fun acceptsDraw(plies: Int, centipawns: Int?): Boolean =
        centipawns != null && plies >= DRAW_MIN_PLIES && abs(centipawns) < DRAW_MAX_CENTIPAWNS

    /** 1.5 to 2.5 seconds after the offer. */
    fun drawAnswerDelayMillis(random: Double): Long = (1_500 + random.coerceIn(0.0, 1.0) * 1_000).toLong()

    /**
     * How long the bot waits after its search. With little time on its clock it moves fast.
     *
     * @param remainingMillis the bot's clock, null in an untimed game
     */
    fun thinkDelayMillis(random: Double, legalMoves: Int, remainingMillis: Long?): Long {
        val base = 450 + random.coerceIn(0.0, 1.0) * 400
        if (remainingMillis == null) return base.toLong()
        val wanted = base + if (legalMoves > 30) 150 else 0
        val most = min(2_000.0, 0.02 * max(0, remainingMillis))
        return min(max(wanted, 300.0), most).toLong()
    }
}
