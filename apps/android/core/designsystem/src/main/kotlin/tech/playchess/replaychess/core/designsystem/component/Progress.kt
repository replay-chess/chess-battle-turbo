package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcMotionToken
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** 0 to 1, over and over. Read it while drawing, not while composing. It stands still at 0 with reduced motion. */
@Composable
internal fun rcLoop(token: RcMotionToken, still: Boolean = false): State<Float> {
    if (still || RcTheme.reduceMotion) return remember { mutableFloatStateOf(0f) }
    return rememberInfiniteTransition(label = "loop").animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(token.durationMillis, easing = token.easing), RepeatMode.Restart),
        label = "loop",
    )
}

/** An open ring that turns, next to the words that say what is going on. With reduced motion it stands still. */
@Composable
fun RcSpinner(modifier: Modifier = Modifier, size: Dp = RcSize.spinner, color: Color = Color.Unspecified, still: Boolean = false) {
    val turn = rcLoop(RcMotion.spin, still)
    val ink = color.takeOrElse { LocalContentColor.current }
    Spacer(
        modifier.size(size).drawBehind {
            val line = RcStroke.spinner.toPx()
            drawArc(
                color = ink,
                startAngle = turn.value * 360f + SPINNER_GAP / 2,
                sweepAngle = 360f - SPINNER_GAP,
                useCenter = false,
                topLeft = Offset(line / 2, line / 2),
                size = Size(this.size.width - line, this.size.height - line),
                style = Stroke(line, cap = StrokeCap.Butt),
            )
        },
    )
}

private const val SPINNER_GAP = 90f

/** [progress] 0 to 1. [height] 4, or 2 at the edge of a card. */
@Composable
fun RcProgressBar(
    progress: Float,
    label: String,
    modifier: Modifier = Modifier,
    height: Dp = RcSize.progress,
    color: Color = RcTheme.colors.accent,
) {
    val shown by animateFloatAsState(progress.coerceIn(0f, 1f), RcMotion.progress.spec(RcTheme.reduceMotion), label = "progress")
    Spacer(
        modifier
            .fillMaxWidth()
            .height(height)
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(progress.coerceIn(0f, 1f), 0f..1f)
            }
            .background(RcTheme.colors.border)
            .drawBehind { drawRect(color, size = Size(size.width * shown, size.height)) },
    )
}

/** One part of a [RcStackedBar]. */
data class RcBarPart(val value: Float, val color: Color)

/** Shares of a whole side by side, 8 high. [description] says the numbers. */
@Composable
fun RcStackedBar(parts: List<RcBarPart>, description: String, modifier: Modifier = Modifier, height: Dp = 8.dp) {
    val track = RcTheme.colors.borderSubtle
    Spacer(
        modifier.fillMaxWidth().height(height).semantics { contentDescription = description }.drawBehind {
            drawRect(track)
            val total = parts.sumOf { it.value.toDouble() }.toFloat()
            if (total <= 0f) return@drawBehind
            var left = 0f
            var sum = 0f
            parts.forEach { part ->
                sum += part.value
                val right = size.width * sum / total
                drawRect(part.color, Offset(left, 0f), Size(right - left, size.height))
                left = right
            }
        },
    )
}

/** Wins, draws and losses. */
@Composable
fun RcResultBar(wins: Int, draws: Int, losses: Int, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    RcStackedBar(
        listOf(
            RcBarPart(wins.toFloat(), colors.good),
            RcBarPart(draws.toFloat(), colors.textMuted),
            RcBarPart(losses.toFloat(), colors.bad),
        ),
        "$wins won, $draws drawn, $losses lost",
        modifier,
    )
}

/** The line at the top of a screen that is being loaded, after 200 ms. */
@Composable
fun RcRouteProgress(modifier: Modifier = Modifier) {
    val run = rcLoop(RcMotion.routeProgress)
    val color = RcTheme.colors.accent
    val still = RcTheme.reduceMotion
    Spacer(
        modifier.fillMaxWidth().height(RcStroke.rule).drawBehind {
            val time = run.value
            val share = when {
                still -> ROUTE_REST
                time < ROUTE_TURN -> ROUTE_REST * time / ROUTE_TURN
                else -> ROUTE_REST + (1 - ROUTE_REST) * (time - ROUTE_TURN) / (1 - ROUTE_TURN)
            }
            drawRect(color, size = Size(size.width * share, size.height))
        },
    )
}

private const val ROUTE_REST = 0.82f
private const val ROUTE_TURN = 0.7f

/** Everything still loading in one region. TalkBack says "Loading…" once and skips the grey shapes. */
@Composable
fun RcSkeletonRegion(modifier: Modifier = Modifier, label: String = "Loading…", content: @Composable () -> Unit) {
    Box(
        modifier.clearAndSetSemantics {
            contentDescription = label
            liveRegion = LiveRegionMode.Polite
        },
    ) { content() }
}

/** One grey block with a light that passes over it. Give it a size. */
@Composable
fun RcSkeleton(modifier: Modifier = Modifier, circle: Boolean = false) {
    val sweep = rcLoop(RcMotion.shimmer)
    val shine = RcTheme.colors.skeletonShine
    val still = RcTheme.reduceMotion
    Spacer(
        modifier
            .clip(if (circle) CircleShape else RectangleShape)
            .background(RcTheme.colors.fill)
            .drawWithCache {
                val brush = Brush.horizontalGradient(listOf(Color.Transparent, shine, Color.Transparent), 0f, size.width)
                onDrawBehind {
                    if (!still) {
                        val shift = size.width * (sweep.value * 2 - 1)
                        drawContext.canvas.save()
                        drawContext.transform.translate(shift, 0f)
                        drawRect(brush)
                        drawContext.canvas.restore()
                    }
                }
            },
    )
}

/** Lines of text, 10 high. The last one is shorter. */
@Composable
fun RcSkeletonText(modifier: Modifier = Modifier, lines: Int = 3) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        repeat(lines) { line ->
            RcSkeleton(Modifier.fillMaxWidth(if (line == lines - 1 && lines > 1) 0.67f else 1f).height(10.dp))
        }
    }
}

/** A list row: a 44 picture, two lines and a tag, 56 high. */
@Composable
fun RcSkeletonRow(modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = RcSpacing.s16),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        RcSkeleton(Modifier.size(44.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcSkeleton(Modifier.fillMaxWidth(0.5f).height(12.dp))
            RcSkeleton(Modifier.fillMaxWidth(0.33f).height(10.dp))
        }
        RcSkeleton(Modifier.size(56.dp, 22.dp))
    }
}

/** A square as wide as its place. */
@Composable
fun RcSkeletonBoard(modifier: Modifier = Modifier) {
    RcSkeleton(modifier.fillMaxWidth().aspectRatio(1f))
}

/** A row of [total] small circles, [filled] of them full: how often a mistake was solved. */
@Composable
fun RcDots(filled: Int, total: Int, description: String, modifier: Modifier = Modifier) {
    val color = RcTheme.colors.text
    Row(modifier.semantics { contentDescription = description }, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        repeat(total) { index ->
            Spacer(
                Modifier.width(7.dp).height(7.dp).drawBehind {
                    val line = 1.2f.dp.toPx()
                    if (index < filled) {
                        drawCircle(color)
                    } else {
                        drawCircle(color, radius = (size.minDimension - line) / 2, style = Stroke(line))
                    }
                },
            )
        }
    }
}
