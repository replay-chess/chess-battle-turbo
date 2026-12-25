package tech.playchess.replaychess.core.board.game

import android.os.SystemClock
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.chess.clock.ClockText
import tech.playchess.replaychess.core.chess.clock.ClockTone
import tech.playchess.replaychess.core.chess.clock.Clocks
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** What a clock shows. */
@Immutable
sealed interface RcClockFace {
    /** Neither clock has started. */
    data class Idle(val millis: Long) : RcClockFace

    /** The other side is to move. */
    data class Waiting(val millis: Long) : RcClockFace

    /** It counts down by itself until [until], a moment of `SystemClock.elapsedRealtime()`. */
    data class Running(val until: Long) : RcClockFace

    /** The game is over, or the server stopped the clock. */
    data class Stopped(val millis: Long) : RcClockFace

    /** A game without clocks: "–". */
    data object Untimed : RcClockFace

    /** "STUDY" while both sides look at the start position. */
    data object Study : RcClockFace

    /** The time is not known yet: it keeps its place and shows nothing. */
    data object Pending : RcClockFace

    companion object {
        /** The running clock of [side]. [now] is on the clock that `Clocks.at` uses. */
        fun running(clocks: Clocks, side: Side, now: Long): Running =
            Running(SystemClock.elapsedRealtime() + clocks.remainingRaw(side, now))
    }
}

/**
 * The clock of a player bar: red, amber or brown while it runs.
 *
 * @param label for TalkBack: "Your clock", "martin_k’s clock"
 * @param compact on a stage 620 tall or less
 * @param narrow in a bar less than 300 wide
 */
@Composable
fun RcClock(face: RcClockFace, label: String, modifier: Modifier = Modifier, compact: Boolean = false, narrow: Boolean = false) {
    val millis = when (face) {
        is RcClockFace.Idle -> face.millis
        is RcClockFace.Waiting -> face.millis
        is RcClockFace.Stopped -> face.millis
        is RcClockFace.Running -> ticking(face.until)
        RcClockFace.Untimed, RcClockFace.Study, RcClockFace.Pending -> 0
    }
    val look = lookOf(face, millis, RcTheme.colors)
    val ease = RcMotion.clockColor
    val reduce = RcTheme.reduceMotion
    val fill by animateColorAsState(look.fill, ease.spec(reduce), label = "clock fill")
    val ink by animateColorAsState(look.ink, ease.spec(reduce), label = "clock ink")
    val line by animateColorAsState(look.line, ease.spec(reduce), label = "clock line")
    val isPending = face == RcClockFace.Pending
    Box(
        modifier
            .testTag("clock")
            .clearAndSetSemantics { if (!isPending) contentDescription = "$label, ${spoken(face, millis)}" }
            .alpha(if (isPending) 0f else 1f)
            .background(fill)
            .border(RcStroke.hairline, line)
            .widthIn(min = if (narrow) 64.dp else RcSize.clockMinWidth)
            .padding(horizontal = if (narrow) RcSpacing.s6 else 10.dp, vertical = if (compact) RcSpacing.s2 else RcSpacing.s4),
        contentAlignment = Alignment.Center,
    ) {
        RcText(textOf(face, millis), if (compact) RcTextRole.ClockCompact else RcTextRole.Clock, color = ink, maxLines = 1, softWrap = false)
    }
}

/** What is left until [until]. It changes when the text of the clock changes, and rests while the app is not visible. */
@Composable
private fun ticking(until: Long): Long {
    var left by remember(until) { mutableLongStateOf(until - SystemClock.elapsedRealtime()) }
    LaunchedEffect(until) {
        while (left > 0) {
            delay(untilNextText(left))
            withFrameMillis { left = until - SystemClock.elapsedRealtime() }
        }
    }
    return left
}

/** How long the text of a clock with [left] stays: until the next second, or the next tenth below ten seconds. */
internal fun untilNextText(left: Long): Long = left % (if (ClockText.isLow(left)) 100 else 1000) + 1

private fun textOf(face: RcClockFace, millis: Long): String = when (face) {
    RcClockFace.Untimed -> "–"
    RcClockFace.Study -> "STUDY"
    RcClockFace.Pending -> "–:––"
    else -> ClockText.clock(millis)
}

private fun spoken(face: RcClockFace, millis: Long): String = when (face) {
    RcClockFace.Untimed, RcClockFace.Pending -> "no clock"
    RcClockFace.Study -> "study phase"
    is RcClockFace.Running -> "${spokenTime(millis)}, running"
    else -> spokenTime(millis)
}

/** "1 hour 2 minutes", "3 minutes 21 seconds", "0 seconds". */
internal fun spokenTime(millis: Long): String {
    val seconds = millis.coerceAtLeast(0) / 1000
    val parts = listOf(seconds / 3600 to "hour", seconds / 60 % 60 to "minute", seconds % 60 to "second").filter { it.first > 0 }
    if (parts.isEmpty()) return "0 seconds"
    return parts.joinToString(" ") { (count, unit) -> if (count == 1L) "1 $unit" else "$count ${unit}s" }
}

private class ClockLook(val fill: Color, val ink: Color, val line: Color)

private fun lookOf(face: RcClockFace, millis: Long, colors: RcColors): ClockLook = when (face) {
    is RcClockFace.Running -> when (ClockText.tone(millis, isRunning = true)) {
        ClockTone.RED -> ClockLook(colors.bad, colors.onStatus, colors.bad)
        ClockTone.AMBER -> ClockLook(colors.warn, colors.onStatus, colors.warn)
        ClockTone.NORMAL, ClockTone.ZERO -> ClockLook(colors.accent, colors.onAccent, colors.accent)
    }
    is RcClockFace.Stopped -> if (millis > 0) {
        ClockLook(colors.surface, colors.text, colors.borderStrong)
    } else {
        ClockLook(colors.surface, colors.bad, colors.bad.copy(alpha = 0.5f))
    }
    is RcClockFace.Waiting -> ClockLook(colors.surface, colors.text, colors.borderStrong)
    is RcClockFace.Idle, RcClockFace.Untimed, RcClockFace.Study, RcClockFace.Pending ->
        ClockLook(colors.surface, colors.textSoft, colors.borderStrong)
}

/** When the ten seconds alarm of the own clock sounds: once below 10 s, and again only after the clock was at 11 s. */
class LowTimeAlarm {
    private var hasRung = false

    /** True once, when the running clock falls below ten seconds. */
    fun rings(left: Long, isRunning: Boolean): Boolean {
        if (!ClockText.isLow(left - REARM_MILLIS)) hasRung = false
        if (!isRunning || left <= 0 || !ClockText.isLow(left) || hasRung) return false
        hasRung = true
        return true
    }

    private companion object {
        const val REARM_MILLIS = 1_000L
    }
}
