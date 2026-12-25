package tech.playchess.replaychess.core.chess.clock

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Both clocks in milliseconds. The clock of [running] counts down from its value at [at]; the other one stands still. For a
 * live game [at] is on the server's clock, for a bot game on the clock the runner is given.
 */
@Serializable
data class Clocks(
    @SerialName("w") val white: Long,
    @SerialName("b") val black: Long,
    @SerialName("run") val running: Side?,
    val at: Long,
) {
    operator fun get(side: Side): Long = if (side == Side.WHITE) white else black

    fun with(side: Side, millis: Long): Clocks = if (side == Side.WHITE) copy(white = millis) else copy(black = millis)

    /** What [side] has left at [now]; below 0 when it ran out. */
    fun remainingRaw(side: Side, now: Long): Long = this[side] - if (running == side) now - at else 0

    /** For display: never below 0. */
    fun remaining(side: Side, now: Long): Long = max(0, remainingRaw(side, now))

    /** The same clocks with their values taken at [now]. */
    fun settled(now: Long): Clocks =
        Clocks(remainingRaw(Side.WHITE, now), remainingRaw(Side.BLACK, now), running, now)

    /** Both clocks stopped at [now], none below 0. */
    fun stopped(now: Long): Clocks = Clocks(remaining(Side.WHITE, now), remaining(Side.BLACK, now), null, now)

    /** The clock of [side] starts at [now] from the value it has; null runs none. */
    fun started(side: Side?, now: Long): Clocks = Clocks(white, black, side, now)

    /** When the running side is out of time; null when no clock runs. */
    val flagAt: Long? get() = running?.let { at + this[it] }

    companion object {
        fun initial(millis: Long, at: Long): Clocks = Clocks(millis, millis, null, at)
    }
}

/** What a move costs on the clock: the rules of the server (`03` section 10.3). */
object MoveClock {
    /** A server does not count a delay on the way: half the round trip, at most this much a move. */
    const val LAG_CREDIT_MAX_MILLIS = 250L

    /** All lag credit of one player in a game, as a share of the initial time. */
    const val LAG_CREDIT_GAME_SHARE = 0.05

    /** A premove always costs a little. */
    const val PREMOVE_MIN_MILLIS = 100L
    private const val RTT_SMOOTHING = 0.2

    fun lagCredit(isPremove: Boolean, roundTripMillis: Double, usedMillis: Long, initialMillis: Long): Long {
        if (isPremove) return 0
        val budget = max(0.0, LAG_CREDIT_GAME_SHARE * initialMillis - usedMillis)
        return floor(max(0.0, minOf(roundTripMillis / 2, LAG_CREDIT_MAX_MILLIS.toDouble(), budget))).toLong()
    }

    sealed interface Charge {
        /** The move came too late: its player loses on time. */
        data class Flagged(val remainingMillis: Long) : Charge

        /** [clockMillis] is what the mover has now, the increment included. The other clock runs. */
        data class Paid(val clocks: Clocks, val clockMillis: Long, val spentMillis: Long, val lagCreditMillis: Long) : Charge
    }

    /** Charges a move [mover] makes at [now]. Without the last three arguments it is a game on this device: no network. */
    fun charge(
        clocks: Clocks,
        mover: Side,
        now: Long,
        initialMillis: Long,
        incrementMillis: Long,
        isPremove: Boolean = false,
        roundTripMillis: Double = 0.0,
        lagUsedMillis: Long = 0,
    ): Charge {
        val turnStart = if (clocks.running == mover) clocks.at else now
        val credit = lagCredit(isPremove, roundTripMillis, lagUsedMillis, initialMillis)
        val spent = max(if (isPremove) PREMOVE_MIN_MILLIS else 0, now - turnStart - credit)
        val left = clocks[mover] - spent
        if (left <= 0) return Charge.Flagged(left)
        val after = left + incrementMillis
        val other = mover.opposite
        return Charge.Paid(
            clocks = Clocks(0, 0, other, now).with(mover, after).with(other, clocks.remainingRaw(other, now)),
            clockMillis = after,
            spentMillis = spent,
            lagCreditMillis = min(credit, max(0, now - turnStart)),
        )
    }

    /** The smoothed round trip after another [sample]. */
    fun smoothRoundTrip(previous: Double?, sample: Double): Double =
        if (previous == null || !previous.isFinite()) sample else previous + RTT_SMOOTHING * (sample - previous)

    /** The time each move took, from the clocks after every ply. */
    fun spentPerMove(clocksMillis: List<Long>, initialMillis: Long, incrementMillis: Long): List<Long> =
        clocksMillis.mapIndexed { index, clock ->
            if (index >= 2) max(0, clocksMillis[index - 2] - clock + incrementMillis) else max(0, initialMillis - clock)
        }
}
