package tech.playchess.replaychess.core.designsystem.chart

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcAdjustable
import tech.playchess.replaychess.core.designsystem.generated.RC_CHROME_MAX_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.haptic.rcHaptics
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The rating of one kind of game over time, 104 high, with a dot on the peak. With fewer than two points it shows a dashed
 * curve and [emptyText].
 *
 * @param description the whole curve in words, from the server
 */
@Composable
fun RcRatingChart(
    points: List<RcRatingPoint>,
    description: String,
    modifier: Modifier = Modifier,
    height: Dp = 104.dp,
    emptyText: String = "Play 5 rated games to see your rating trend",
) {
    val colors = RcTheme.colors
    val line = remember(points) { ratingLine(points) }
    if (line.points.size < 2) {
        Box(modifier.fillMaxWidth().height(height), contentAlignment = Alignment.Center) {
            Spacer(Modifier.fillMaxSize().ghostCurve(colors.borderDashed))
            RcText(emptyText, RcTextRole.Ui, Modifier.background(colors.surface).padding(horizontal = RcSpacing.s8), color = colors.textSoft)
        }
        return
    }
    val base = colors.border
    val ink = colors.accent
    val ground = colors.surface
    Spacer(
        modifier.fillMaxWidth().height(height).semantics { contentDescription = description }.drawWithCache {
            val stroke = 1.75f.dp.toPx()
            val dot = 3.5f.dp.toPx()
            val inset = dot + 1.dp.toPx()
            val bottom = size.height - RcStroke.hairline.toPx()
            fun place(point: ChartPoint) = Offset(
                point.x * size.width,
                inset + point.y * (bottom - 2 * inset),
            )
            val curve = Path()
            line.points.forEachIndexed { index, point ->
                val at = place(point)
                if (index == 0) curve.moveTo(at.x, at.y) else curve.lineTo(at.x, at.y)
            }
            val area = Path().apply {
                addPath(curve)
                lineTo(size.width, bottom)
                lineTo(0f, bottom)
                close()
            }
            val peak = place(line.points[line.peak]).let { it.copy(x = it.x.coerceIn(dot, size.width - dot)) }
            onDrawBehind {
                drawPath(area, ink, alpha = AREA_ALPHA)
                drawRect(base, Offset(0f, bottom), Size(size.width, size.height - bottom))
                drawPath(curve, ink, style = Stroke(stroke, cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawCircle(ground, dot + 1.5f.dp.toPx(), peak)
                drawCircle(ink, dot, peak)
            }
        },
    )
}

private const val AREA_ALPHA = 0.06f

private fun Modifier.ghostCurve(color: Color): Modifier = drawWithCache {
    val curve = Path().apply {
        moveTo(0f, size.height * 0.86f)
        cubicTo(size.width * 0.3f, size.height * 0.8f, size.width * 0.4f, size.height * 0.3f, size.width * 0.62f, size.height * 0.34f)
        cubicTo(size.width * 0.78f, size.height * 0.37f, size.width * 0.86f, size.height * 0.2f, size.width, size.height * 0.14f)
    }
    val dash = 4.dp.toPx()
    val style = Stroke(1.5f.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash)))
    onDrawBehind { drawPath(curve, color, style = style) }
}

/**
 * Who was better after every move, the viewer's side up. A tap or a finger that slides jumps to a move, with a haptic for each.
 *
 * @param shares the viewer's winning chances, 0 to 100, of the start position and after every graded move
 * @param totalPlies of the game: moves that are not graded yet leave the right part empty
 * @param ticks the viewer's own errors and brilliant moves, [RcGraphTick.Grades]
 * @param currentPly the shown move, from 0. Null or -1: no line
 * @param valueText what TalkBack says for a move: "19.Qd2, Miss"
 */
@Composable
fun RcEvalGraph(
    shares: List<Float>,
    totalPlies: Int,
    ticks: List<RcGraphTick>,
    onPly: (Int) -> Unit,
    modifier: Modifier = Modifier,
    currentPly: Int? = null,
    axis: Boolean = true,
    valueText: (Int) -> String = { "Move ${it / 2 + 1}" },
) {
    val colors = RcTheme.colors
    val haptics = rcHaptics()
    val graded = (shares.size - 1).coerceAtLeast(0)
    val current = currentPly?.takeIf { it in 0 until totalPlies }
    val latest by rememberUpdatedState(current)
    val jump by rememberUpdatedState { x: Float ->
        val ply = plyAt(x, totalPlies, graded)
        if (ply != null && ply != latest) {
            haptics.perform(RcHaptic.ValueStep)
            onPly(ply)
        }
    }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        Spacer(
            Modifier
                .fillMaxWidth()
                .height(RcBoardTokens.evalGraphHeight.dp)
                .background(colors.bg)
                .border(RcStroke.hairline, colors.border)
                .rcAdjustable(
                    value = (current ?: 0).toFloat(),
                    range = 0f..(graded - 1).coerceAtLeast(1).toFloat(),
                    label = "Evaluation graph. Ticks mark your errors; select a move on the graph to jump.",
                    text = current?.let(valueText) ?: "Start position",
                    step = 1f,
                    enabled = graded > 1,
                ) { onPly(Math.round(it)) }
                .focusable()
                .pointerInput(Unit) {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        val drag = awaitHorizontalTouchSlopOrCancellation(down.id) { move, _ ->
                            move.consume()
                            jump(move.position.x / size.width)
                        }
                        if (drag != null) {
                            horizontalDrag(drag.id) { move ->
                                move.consume()
                                jump(move.position.x / size.width)
                            }
                        } else if (currentEvent.changes.none { it.pressed || it.isConsumed }) {
                            jump(down.position.x / size.width)
                        }
                    }
                }
                .graph(shares, totalPlies, ticks, GraphInk(colors.text, colors.accent, colors.accentArea))
                .currentLine({ latest }, totalPlies, colors.text),
        )
        if (axis) {
            Layout(
                content = { for (word in listOf("Move 1", "End", "Tap the graph to jump")) RcText(word, RcTextRole.Axis, color = colors.textSoft, maxLines = 1) },
                modifier = Modifier.fillMaxWidth().clearAndSetSemantics { },
            ) { measurables, constraints ->
                val (first, last, hint) = measurables.map { it.measure(Constraints()) }
                val width = constraints.maxWidth
                layout(width, first.height) {
                    first.place(0, 0)
                    last.place(width - last.width, 0)
                    // Large text leaves no room for the hint.
                    val x = (width - hint.width) / 2
                    if (x >= maxOf(first.width, last.width) + RcSpacing.s8.roundToPx()) hint.place(x, 0)
                }
            }
        }
    }
}

private class GraphInk(val text: Color, val line: Color, val area: Color)

private fun Modifier.graph(shares: List<Float>, totalPlies: Int, ticks: List<RcGraphTick>, ink: GraphInk): Modifier = drawWithCache {
    val points = graphLine(shares, totalPlies).map { Offset(it.x * size.width, it.y * size.height) }
    val curve = Path()
    points.forEachIndexed { index, at -> if (index == 0) curve.moveTo(at.x, at.y) else curve.lineTo(at.x, at.y) }
    val area = Path()
    if (points.isNotEmpty()) {
        area.addPath(curve)
        area.lineTo(points.last().x, size.height)
        area.lineTo(points.first().x, size.height)
        area.close()
    }
    val hair = RcStroke.hairline.toPx()
    val tick = 2.dp.toPx()
    val style = Stroke(1.5f.dp.toPx(), join = StrokeJoin.Round)
    onDrawBehind {
        drawRect(ink.text, Offset(0f, (size.height - hair) / 2), Size(size.width, hair), alpha = MIDLINE_ALPHA)
        drawPath(area, ink.area)
        drawPath(curve, ink.line, style = style)
        ticks.forEach {
            val x = graphX(it.ply + 1, totalPlies) * size.width
            drawRect(it.grade.color, Offset((x - tick / 2).coerceIn(0f, size.width - tick), 0f), Size(tick, size.height))
        }
    }
}

/** Reads the ply while drawing: a finger that slides does not draw the curve again. */
private fun Modifier.currentLine(ply: () -> Int?, totalPlies: Int, color: Color): Modifier = drawBehind {
    val at = ply() ?: return@drawBehind
    val x = (graphX(at + 1, totalPlies) * size.width).coerceIn(0f, size.width - 1.dp.toPx())
    val dash = 3.dp.toPx()
    drawLine(
        color,
        Offset(x, 0f),
        Offset(x, size.height),
        1.dp.toPx(),
        pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash)),
    )
}

private const val MIDLINE_ALPHA = 0.2f

/**
 * One line of a bar chart: a name, a bar 8 high and the number.
 *
 * @param mark a comparison on the bar, 0 to 1: the average of players of the same strength
 */
@Composable
fun RcBarRow(
    label: String,
    value: Float,
    valueText: String,
    modifier: Modifier = Modifier,
    mark: Float? = null,
    markText: String? = null,
    labelWidth: Dp = 96.dp,
    color: Color = RcTheme.colors.accent,
) {
    val colors = RcTheme.colors
    val markColor = colors.warn
    val isAbove = LocalDensity.current.fontScale > RC_CHROME_MAX_FONT_SCALE
    val spoken = modifier.fillMaxWidth().clearAndSetSemantics {
        contentDescription = if (markText == null) "$label: $valueText" else "$label: $valueText, $markText"
    }
    val name = @Composable { place: Modifier -> RcText(label, RcTextRole.Ui, place, color = colors.text) }
    val bar = @Composable { place: Modifier ->
        Spacer(
            place.height(14.dp).drawBehind {
                val thick = 8.dp.toPx()
                val top = (size.height - thick) / 2
                drawRect(colors.borderSubtle, Offset(0f, top), Size(size.width, thick))
                drawRect(color, Offset(0f, top), Size(size.width * value.coerceIn(0f, 1f), thick))
                if (mark != null) {
                    val line = 2.dp.toPx()
                    val x = (size.width * mark.coerceIn(0f, 1f) - line / 2).coerceIn(0f, size.width - line)
                    drawRect(markColor, Offset(x, 0f), Size(line, size.height))
                }
            },
        )
    }
    val figure = @Composable { RcText(valueText, RcTextRole.Rating, color = colors.text, maxLines = 1) }
    if (isAbove) {
        Column(spoken, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            name(Modifier)
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                bar(Modifier.weight(1f))
                figure()
            }
        }
    } else {
        Row(spoken, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            name(Modifier.width(labelWidth))
            bar(Modifier.weight(1f))
            figure()
        }
    }
}
