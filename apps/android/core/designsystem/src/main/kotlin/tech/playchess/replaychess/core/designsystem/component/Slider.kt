package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.haptic.rcHaptics
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.abs
import kotlin.math.round

/** A mark under the slider. */
data class RcTick(val value: Float, val label: String)

/**
 * @param step the value moves in these steps, each with a haptic; 0: no steps
 * @param valueText what TalkBack says: "1400, club player"
 */
@Composable
fun RcSlider(
    value: Float,
    onChange: (Float) -> Unit,
    range: ClosedFloatingPointRange<Float>,
    label: String,
    modifier: Modifier = Modifier,
    step: Float = 0f,
    ticks: List<RcTick> = emptyList(),
    enabled: Boolean = true,
    valueText: (Float) -> String = { round(it).toInt().toString() },
    onChangeFinished: () -> Unit = {},
) {
    val colors = RcTheme.colors
    val haptics = rcHaptics()
    val source = remember { MutableInteractionSource() }
    val latest by rememberUpdatedState(value)
    val change by rememberUpdatedState { raw: Float ->
        val next = snap(raw, range, step)
        if (next != latest) {
            if (step > 0) haptics.perform(RcHaptic.ValueStep)
            onChange(next)
        }
    }
    val finished by rememberUpdatedState(onChangeFinished)
    Column(modifier.fillMaxWidth()) {
        Spacer(
            Modifier
                .fillMaxWidth()
                .height(RcSize.touchTarget)
                .rcAdjustable(value, range, label, valueText(value), step, enabled) { change(it) }
                .onKeyEvent { event ->
                    val move = if (step > 0) step else (range.endInclusive - range.start) / 20
                    val by = when (event.key) {
                        Key.DirectionRight, Key.DirectionUp -> move
                        Key.DirectionLeft, Key.DirectionDown -> -move
                        else -> return@onKeyEvent false
                    }
                    if (enabled && event.type == KeyEventType.KeyDown) change(latest + by)
                    true
                }
                .focusable(enabled, source)
                .indication(source, rcFocusRing())
                .pointerInput(enabled, range) {
                    if (!enabled) return@pointerInput
                    val inset = RcSize.sliderThumb.toPx() / 2
                    fun at(x: Float): Float {
                        val share = ((x - inset) / (size.width - 2 * inset)).coerceIn(0f, 1f)
                        return range.start + share * (range.endInclusive - range.start)
                    }
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        val drag = awaitHorizontalTouchSlopOrCancellation(down.id) { move, _ ->
                            move.consume()
                            change(at(move.position.x))
                        }
                        if (drag != null) {
                            horizontalDrag(drag.id) { move ->
                                move.consume()
                                change(at(move.position.x))
                            }
                            finished()
                        } else if (currentEvent.changes.none { it.pressed } && currentEvent.changes.none { it.isConsumed }) {
                            change(at(down.position.x))
                            finished()
                        }
                    }
                }
                .drawBehind {
                    val radius = RcSize.sliderThumb.toPx() / 2
                    val share = (value - range.start) / (range.endInclusive - range.start)
                    val thick = RcSize.sliderTrack.toPx()
                    val top = (size.height - thick) / 2
                    val width = size.width - 2 * radius
                    val x = radius + width * share.coerceIn(0f, 1f)
                    val ink = if (enabled) colors.accent else colors.accentDisabled
                    drawRect(colors.border, Offset(radius, top), Size(width, thick))
                    drawRect(ink, Offset(radius, top), Size(x - radius, thick))
                    drawCircle(colors.bg, radius, Offset(x, size.height / 2))
                    drawCircle(ink, radius, Offset(x, size.height / 2))
                },
        )
        if (ticks.isNotEmpty()) Ticks(ticks, range)
    }
}

/** The value of the [step] nearest to [raw]. */
internal fun snap(raw: Float, range: ClosedFloatingPointRange<Float>, step: Float): Float {
    val inside = raw.coerceIn(range)
    if (step <= 0f) return inside
    return (range.start + round((inside - range.start) / step) * step).coerceIn(range)
}

/** Labels centred under their value, the first and the last kept inside. */
@Composable
private fun Ticks(ticks: List<RcTick>, range: ClosedFloatingPointRange<Float>) {
    val color = RcTheme.colors.textSoft
    Layout(
        content = { ticks.forEach { RcText(it.label, RcTextRole.Axis, color = color, maxLines = 1) } },
        modifier = Modifier.fillMaxWidth().clearAndSetSemantics { },
    ) { measurables, constraints ->
        val texts = measurables.map { it.measure(constraints.copy(minWidth = 0, minHeight = 0)) }
        val inset = RcSize.sliderThumb.toPx() / 2
        layout(constraints.maxWidth, texts.maxOf { it.height }) {
            texts.forEachIndexed { index, text ->
                val share = (ticks[index].value - range.start) / (range.endInclusive - range.start)
                val centre = inset + share * (constraints.maxWidth - 2 * inset)
                text.place((centre - text.width / 2f).toInt().coerceIn(0, (constraints.maxWidth - text.width).coerceAtLeast(0)), 0)
            }
        }
    }
}

/** A value that TalkBack changes with the volume keys. */
internal fun Modifier.rcAdjustable(
    value: Float,
    range: ClosedFloatingPointRange<Float>,
    label: String,
    text: String,
    step: Float = 0f,
    enabled: Boolean = true,
    onChange: (Float) -> Unit,
): Modifier = semantics {
    contentDescription = label
    stateDescription = text
    val steps = if (step > 0) (round((range.endInclusive - range.start) / step).toInt() - 1).coerceAtLeast(0) else 0
    progressBarRangeInfo = ProgressBarRangeInfo(value.coerceIn(range), range, steps)
    if (enabled) {
        setProgress { target ->
            if (abs(target - value) < 1e-4f) return@setProgress false
            onChange(target)
            true
        }
    } else {
        disabled()
    }
}

/** The set has no plus and no minus: they are drawn here on the grid of the icons, 16 of 24, line 2. */
@Composable
internal fun StepButton(plus: Boolean, label: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val ink = if (enabled) colors.text else colors.textDisabled
    Box(
        Modifier
            .width(RcSize.touchTarget)
            .fillMaxHeight()
            .background(if (pressed) colors.fill else Color.Transparent)
            .rcControl(source, onClick, enabled)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Spacer(
            Modifier.width(RcSize.iconControl).height(RcSize.iconControl).drawBehind {
                val unit = size.width / 24
                val line = 2 * unit
                drawLine(ink, Offset(5 * unit, 12 * unit), Offset(19 * unit, 12 * unit), line, StrokeCap.Round)
                if (plus) drawLine(ink, Offset(12 * unit, 5 * unit), Offset(12 * unit, 19 * unit), line, StrokeCap.Round)
            },
        )
    }
}

internal fun Modifier.rcQuarterLeft(): Modifier = rotate(-90f)
