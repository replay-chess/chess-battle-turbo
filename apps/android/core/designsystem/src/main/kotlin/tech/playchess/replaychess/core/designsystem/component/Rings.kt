package tech.playchess.replaychess.core.designsystem.component

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.LongState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.PI
import kotlin.math.sin

/**
 * A ring that empties from 12 o'clock. It says nothing by itself: words or digits stand beside it.
 *
 * @param share 1 full to 0 empty. It is read while drawing, so a ring that moves composes nothing again
 */
@Composable
fun RcRing(share: () -> Float, modifier: Modifier = Modifier, size: Dp = 36.dp, color: Color = RcTheme.colors.accent) {
    val track = RcTheme.colors.border
    Spacer(
        modifier.size(size).clearAndSetSemantics { }.drawBehind {
            val unit = this.size.minDimension / 36
            val line = Stroke(3 * unit)
            val corner = Offset(3 * unit, 3 * unit)
            val box = Size(30 * unit, 30 * unit)
            drawCircle(track, 15 * unit, style = line)
            drawArc(color, -90f, 360f * share().coerceIn(0f, 1f), false, corner, box, style = line)
        },
    )
}

/**
 * A countdown that runs by itself: a ring, and "0:30" beside it. The last five seconds are red and beat once a second. With
 * reduced motion there are only the digits.
 *
 * @param until when it ends, on the clock of `SystemClock.elapsedRealtime()`
 * @param totalMillis the length of the whole countdown, for the ring
 * @param digits null: only the ring
 * @param isUrgent false when the end is something to look forward to: no red, no beat
 */
@Composable
fun RcCountdown(
    until: Long,
    totalMillis: Long,
    modifier: Modifier = Modifier,
    size: Dp = 36.dp,
    color: Color = RcTheme.colors.accent,
    digits: RcTextRole? = RcTextRole.Clock,
    gap: Dp = RcSpacing.sheetGap,
    isUrgent: Boolean = true,
) {
    val still = RcTheme.reduceMotion
    val left = rememberTimeLeft(until, if (still) 250 else 33)
    val seconds by remember(left) { derivedStateOf { wholeSeconds(left.longValue) } }
    val isLast = isUrgent && seconds <= LAST_SECONDS
    val bad = RcTheme.colors.bad
    Row(
        modifier.clearAndSetSemantics { contentDescription = if (seconds == 1) "1 second left" else "$seconds seconds left" },
        horizontalArrangement = Arrangement.spacedBy(gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!still || digits == null) {
            RcRing({ left.longValue.toFloat() / totalMillis.coerceAtLeast(1) }, size = size, color = if (isLast) bad else color)
        }
        if (digits != null) {
            RcText(
                rcCountdown(seconds),
                digits,
                Modifier.graphicsLayer {
                    val scale = if (still || !isUrgent) 1f else countdownBeat(left.longValue)
                    scaleX = scale
                    scaleY = scale
                },
                color = if (isLast) bad else RcTheme.colors.text,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

/** What is left until a moment of `SystemClock.elapsedRealtime()`, never below 0. It rests while the app is not visible. */
@Composable
internal fun rememberTimeLeft(until: Long, stepMillis: Long): LongState {
    val left = remember(until) { mutableLongStateOf(timeLeft(until)) }
    LaunchedEffect(left, stepMillis) {
        while (left.longValue > 0) {
            delay(stepMillis)
            withFrameMillis { left.longValue = timeLeft(until) }
        }
    }
    return left
}

private fun timeLeft(until: Long): Long = (until - SystemClock.elapsedRealtime()).coerceAtLeast(0)

private const val LAST_SECONDS = 5

/** 1, 1.08 and 1 again in each of the last five seconds. */
internal fun countdownBeat(millis: Long): Float {
    if (millis <= 0 || millis > LAST_SECONDS * 1000) return 1f
    val part = 1f - (millis % 1000) / 1000f
    return 1f + (RcMotion.countdownBeat.fromScale - 1f) * sin(part * PI.toFloat())
}

private fun wholeSeconds(millis: Long): Int = ((millis + 999) / 1000).toInt()

/** 30 is "0:30", 90 is "1:30". */
fun rcCountdown(seconds: Int): String {
    val left = seconds.coerceAtLeast(0)
    return "${left / 60}:${(left % 60).toString().padStart(2, '0')}"
}

/**
 * How well a lesson went.
 *
 * @param size 44 on the summary, 16 on cards and rows
 * @param animate the stars appear one after the other
 */
@Composable
fun RcStars(stars: Int, modifier: Modifier = Modifier, size: Dp = 16.dp, animate: Boolean = false) {
    val earned = stars.coerceIn(0, MAX_STARS)
    val colors = RcTheme.colors
    val moves = animate && !RcTheme.reduceMotion
    Row(
        modifier.clearAndSetSemantics { contentDescription = "$earned of $MAX_STARS stars" },
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        repeat(MAX_STARS) { index ->
            val pop = remember(moves) { Animatable(if (moves) 0f else 1f) }
            LaunchedEffect(moves) {
                if (!moves) return@LaunchedEffect
                delay(index * RcMotion.star.staggerMillis.toLong())
                pop.animateTo(1f, RcMotion.star.spec(false))
            }
            val tint = if (index < earned) colors.amber500 else colors.textDisabled.copy(alpha = colors.textDisabled.alpha * RcOpacity.starOff)
            Image(
                painterResource(RcIcon.Star.res()),
                null,
                Modifier.size(size).graphicsLayer {
                    alpha = pop.value
                    val scale = RcMotion.star.fromScale + (1 - RcMotion.star.fromScale) * pop.value
                    scaleX = scale
                    scaleY = scale
                },
                colorFilter = ColorFilter.tint(tint),
            )
        }
    }
}

private const val MAX_STARS = 3
