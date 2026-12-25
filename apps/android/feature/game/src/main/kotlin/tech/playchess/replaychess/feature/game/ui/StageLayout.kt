package tech.playchess.replaychess.feature.game.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import tech.playchess.replaychess.core.designsystem.generated.RcSize

/**
 * How the stage divides its place.
 *
 * @param foot what the system draws over the lower edge. Upright the buttons lie there; beside the board it is a player's clock.
 */
@Immutable
internal data class StageLayout(val width: Dp, val height: Dp, val foot: Dp = 0.dp) {
    /** The board on the left, everything else on the right. */
    val isSide: Boolean = width > height
    val isCompact: Boolean = height <= RcSize.compactStageHeight
    private val bar: Dp get() = if (isCompact) RcSize.playerBarCompact else RcSize.playerBar

    /** The widest board. [zone]: what has to stay visible under it. */
    fun board(zone: Dp): Dp {
        val high = height - bar * 2 - if (isSide) foot else zone
        val wide = if (isSide) width - MIN_PANEL else width
        return maxOf(minOf(RcSize.minBoard, wide), minOf(high, wide, RcSize.maxBoardPlay))
    }

    /** How wide a player bar is. */
    val seat: Dp get() = if (isSide) board(zone = 0.dp) else minOf(width, RcSize.maxBoardPlay)

    companion object {
        val MIN_PANEL = 320.dp

        /** What the card of a finished game needs to show its result, its accuracy and its buttons without scrolling. */
        val CARD = 316.dp

        /** A message of one line. This much stays free, so that the board does not move when one comes. */
        val MESSAGE = 64.dp
    }
}

/**
 * The parts of an upright screen from top to bottom. The board takes what the words and the buttons leave, down to its least
 * size; then the words scroll.
 *
 * @param card the height that [below] needs when it fills the rest, or null when it is as high as its content
 */
@Composable
internal fun StageStack(
    above: @Composable () -> Unit,
    board: @Composable () -> Unit,
    beneath: @Composable () -> Unit,
    below: @Composable () -> Unit,
    bottom: @Composable () -> Unit,
    card: Dp?,
    modifier: Modifier = Modifier,
) = Layout(listOf(above, board, beneath, below, bottom), modifier) { (aboves, boards, beneaths, belows, bottoms), constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val column = minOf(width, RcSize.maxBoardPlay.roundToPx())
    val least = minOf(RcSize.minBoard.roundToPx(), column)
    val wide = Constraints(minWidth = column, maxWidth = column)
    val top = aboves.map { it.measure(wide) }
    val low = beneaths.map { it.measure(wide) }
    val foot = bottoms.map { it.measure(Constraints(minWidth = width, maxWidth = width)) }
    val room = maxOf(0, height - top.sumOf { it.height } - low.sumOf { it.height } - foot.sumOf { it.height })
    val words = if (card == null) belows.map { it.measure(wide.copy(maxHeight = maxOf(0, room - least))) } else emptyList()
    val kept = if (card == null) maxOf(words.sumOf { it.height }, StageLayout.MESSAGE.roundToPx()) else card.roundToPx()
    val side = minOf(column, room - kept).coerceIn(least, column)
    val picture = boards.map { it.measure(Constraints.fixed(side, side)) }
    val rest = if (card == null) words else belows.map { it.measure(Constraints.fixed(width, maxOf(0, room - side))) }
    layout(width, height) {
        var y = 0
        for (part in top + picture + low + rest) {
            part.place((width - part.width) / 2, y)
            y += part.height
        }
        y = height
        for (part in foot.asReversed()) {
            y -= part.height
            part.place(0, y)
        }
    }
}

/** Wider than its place by [margin] on both sides: rows with a margin of their own inside a sheet. */
internal fun Modifier.bleed(margin: Dp): Modifier = layout { measurable, constraints ->
    val extra = margin.roundToPx() * 2
    val placeable = measurable.measure(constraints.offset(horizontal = extra))
    layout(placeable.width - extra, constraints.constrainHeight(placeable.height)) { placeable.place(-extra / 2, 0) }
}
