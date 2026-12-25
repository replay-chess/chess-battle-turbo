package tech.playchess.replaychess.core.chess.clock

import kotlin.math.max

/** How clocks and countdowns look. */
object ClockText {
    private const val LOW_MILLIS = 10_000L
    private const val AMBER_MILLIS = 60_000L
    private const val RED_MILLIS = 20_000L

    /** "10:00", "1:01", "0:09.6" below ten seconds, "1:02:05" from an hour, "0:00" at zero. Always rounded down. */
    fun clock(millis: Long): String {
        if (millis <= 0) return "0:00"
        if (millis < LOW_MILLIS) return "0:0${millis / 1_000}.${millis % 1_000 / 100}"
        val total = millis / 1_000
        val hours = total / 3_600
        val minutes = total % 3_600 / 60
        val seconds = twoDigits(total % 60)
        return if (hours > 0) "$hours:${twoDigits(minutes)}:$seconds" else "$minutes:$seconds"
    }

    /** "0:30": whole seconds, rounded up, for the study, first-move, reconnect and rematch countdowns. */
    fun countdown(millis: Long): String {
        val total = max(0, Math.floorDiv(millis + 999, 1_000L))
        return "${total / 60}:${twoDigits(total % 60)}"
    }

    private fun twoDigits(value: Long): String = value.toString().padStart(2, '0')

    /** Below ten seconds the clock shows tenths. */
    fun isLow(millis: Long): Boolean = millis < LOW_MILLIS

    fun tone(millis: Long, isRunning: Boolean): ClockTone = when {
        !isRunning -> if (millis <= 0) ClockTone.ZERO else ClockTone.NORMAL
        millis <= RED_MILLIS -> ClockTone.RED
        millis <= AMBER_MILLIS -> ClockTone.AMBER
        else -> ClockTone.NORMAL
    }
}

/** Which colours a clock takes. [ZERO] is red text on the chip of a clock that stands still. */
enum class ClockTone { NORMAL, AMBER, RED, ZERO }
