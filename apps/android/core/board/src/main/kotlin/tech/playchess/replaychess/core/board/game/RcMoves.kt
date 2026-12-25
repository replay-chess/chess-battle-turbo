package tech.playchess.replaychess.core.board.game

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcRadius
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * A move in a strip or a list.
 *
 * @param ply counted from White's first move of the game, also when it starts from a later position: 1 is White's, 2 is
 *   Black's answer
 * @param grade only in a review, never during a live game
 */
@Immutable
data class RcMoveItem(val ply: Int, val san: String, val grade: RcMoveGrade? = null) {
    val side: Side get() = if (ply % 2 == 1) Side.WHITE else Side.BLACK
    val number: Int get() = (ply - 1) / 2 + 1

    /** "12.Nf3", "12…Nf6". */
    val text: String get() = MoveText.numbered(ply, san)

    /** "12. White, Nf3, Blunder". */
    internal val spoken: String get() = "$number. ${side.label}, $san${grade?.let { ", ${it.label}" }.orEmpty()}"

    companion object {
        /** The moves of a game that starts at [startPly], 0 for a normal game. */
        fun list(sans: List<String>, startPly: Int = 0, grades: List<RcMoveGrade?> = emptyList()): List<RcMoveItem> =
            sans.mapIndexed { index, san -> RcMoveItem(startPly + index + 1, san, grades.getOrNull(index)) }
    }
}

enum class RcMoveStripStyle {
    /** Under a live game. */
    Game,

    /** In a review: smaller, with the grades. */
    Review,
}

/**
 * The moves in one line that scrolls.
 *
 * @param current the ply on the board
 * @param onSelect gets a ply
 * @param onList the button at the end that opens the whole list: put [RcMoveList] into an `RcSheet` titled "Moves" with
 *   `RcSheetHeight.Sixty` and `scrolls = false`
 */
@Composable
fun RcMoveStrip(
    moves: List<RcMoveItem>,
    current: Int?,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    style: RcMoveStripStyle = RcMoveStripStyle.Game,
    onList: (() -> Unit)? = null,
) {
    val colors = RcTheme.colors
    val index = moves.indexOfFirst { it.ply == current }
    val list = rememberLazyListState(index.coerceAtLeast(0))
    KeepInTheMiddle(list, index, moves.size)
    RcChromeFontScale {
        Row(
            modifier.fillMaxWidth().height(RcSize.rowMove).rcEdges(colors.border, top = true, bottom = true).semantics { isTraversalGroup = true },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LazyRow(
                Modifier.weight(1f).testTag("move-strip"),
                state = list,
                contentPadding = PaddingValues(horizontal = RcSpacing.s8),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s2),
            ) {
                itemsIndexed(moves, key = { _, move -> move.ply }) { position, move ->
                    StripCell(move, move.ply == current, isFirst = position == 0, style, onSelect)
                }
            }
            if (onList != null) {
                Spacer(Modifier.width(RcStroke.hairline).fillMaxHeight().background(colors.border))
                RcIconButton(RcIcon.MoveList, "Show All Moves", onClick = onList)
            }
        }
    }
}

/** The shown move stays in the middle; at the end of the line the newest one lies at the edge. */
@Composable
private fun KeepInTheMiddle(list: LazyListState, index: Int, count: Int) {
    val reduce = RcTheme.reduceMotion
    val density = LocalDensity.current
    val wide by remember(list) { derivedStateOf { list.layoutInfo.viewportSize.width } }
    // What the line was last scrolled for. In another place, such as a turned phone or larger text, the move is simply there.
    var place by remember(list) { mutableStateOf<Pair<Int, Density>?>(null) }
    LaunchedEffect(index, count, wide, density) {
        if (index < 0) {
            // The position before the first move: the line shows its beginning again.
            if (place != null) list.animateScrollToItem(0)
            return@LaunchedEffect
        }
        val here = wide to density
        val isNewPlace = place != here
        if (isNewPlace && place != null) withFrameNanos { }
        val shown = list.layoutInfo.visibleItemsInfo
        val width = (shown.firstOrNull { it.index == index } ?: shown.firstOrNull())?.size ?: 0
        val offset = -(wide - width) / 2
        if (reduce || isNewPlace) list.scrollToItem(index, offset) else list.animateScrollToItem(index, offset)
        place = here
    }
}

@Composable
private fun StripCell(move: RcMoveItem, isCurrent: Boolean, isFirst: Boolean, style: RcMoveStripStyle, onSelect: (Int) -> Unit) {
    val colors = RcTheme.colors
    val isGame = style == RcMoveStripStyle.Game
    val fill = if (isGame) colors.accent else colors.accentSelection
    Row(
        Modifier
            .height(RcSize.rowMove)
            .widthIn(min = RcSize.touchTarget)
            .background(if (isCurrent) fill else Color.Transparent)
            .clickable(role = Role.Button) { onSelect(move.ply) }
            .semantics {
                contentDescription = move.spoken
                selected = isCurrent
            }
            .padding(horizontal = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(
            if (move.side == Side.WHITE || isFirst || !isGame) move.text else move.san,
            if (isGame) RcTextRole.Move else RcTextRole.MoveReview,
            Modifier.clearAndSetSemantics { },
            color = if (isCurrent && isGame) colors.onAccent else colors.text,
            maxLines = 1,
            softWrap = false,
        )
        if (!isGame) move.grade?.let { RcGradeBadge(it, size = RcBoardTokens.badgeStrip.dp, description = null) }
    }
}

/** One line of a move list. [isEarlier]: from before the game. */
internal data class MoveRow(val number: Int, val white: RcMoveItem?, val black: RcMoveItem?, val isEarlier: Boolean = false)

internal fun moveRows(moves: List<RcMoveItem>, isEarlier: Boolean = false): List<MoveRow> {
    val rows = mutableListOf<MoveRow>()
    for (move in moves) {
        if (rows.lastOrNull()?.number != move.number) rows += MoveRow(move.number, null, null, isEarlier)
        val row = rows.last()
        rows[rows.lastIndex] = if (move.side == Side.WHITE) row.copy(white = move) else row.copy(black = move)
    }
    return rows
}

/**
 * All moves, two in a line. It scrolls by itself, keeps [current] in sight, and composes only the lines on the screen.
 *
 * @param earlier the moves before the start position, from the real game. They cannot be tapped, and "Game starts here"
 *   follows them
 * @param mutesEarlier grey instead of blue: games of a legend
 */
@Composable
fun RcMoveList(
    moves: List<RcMoveItem>,
    current: Int?,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    earlier: List<RcMoveItem> = emptyList(),
    mutesEarlier: Boolean = false,
    contentPadding: PaddingValues = PaddingValues(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s4),
) {
    val before = remember(earlier) { moveRows(earlier, isEarlier = true) }
    val rows = remember(before, moves) { before + moveRows(moves) }
    val row = rows.indexOfFirst { !it.isEarlier && (it.white?.ply == current || it.black?.ply == current) }
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (row - 2).coerceAtLeast(0))
    LaunchedEffect(row, rows.size) {
        val shown = list.layoutInfo.visibleItemsInfo
        if (row < 0 || shown.isEmpty()) return@LaunchedEffect
        val item = shown.firstOrNull { it.index == row }
        val end = list.layoutInfo.viewportEndOffset
        when {
            item == null || item.offset < 0 -> list.scrollToItem(row)
            item.offset + item.size > end -> list.scrollToItem(row, item.size - end)
        }
    }
    val digits = if ((rows.lastOrNull()?.number ?: 0) < 100) NumberColumn else WideNumberColumn
    val numbers = RcSpacing.s8 + digits * LocalDensity.current.fontScale.coerceAtLeast(1f)
    LazyColumn(modifier.testTag("move-list").semantics { isTraversalGroup = true }, state = list, contentPadding = contentPadding) {
        itemsIndexed(rows, key = { _, line -> if (line.isEarlier) -line.number else line.number }) { index, line ->
            if (index == before.size && index > 0) GameStartsHere()
            Row(Modifier.fillMaxWidth().height(RcSize.rowMove), verticalAlignment = Alignment.CenterVertically) {
                RcText(
                    "${line.number}.",
                    RcTextRole.Rating,
                    Modifier.width(numbers).padding(start = RcSpacing.s8).clearAndSetSemantics { },
                    color = RcTheme.colors.textSoft,
                    maxLines = 1,
                    softWrap = false,
                )
                ListCell(line, line.white, current, onSelect, mutesEarlier, Modifier.weight(1f))
                ListCell(line, line.black, current, onSelect, mutesEarlier, Modifier.weight(1f))
            }
        }
    }
}

/** Two digits and a dot. */
private val NumberColumn = 26.dp

/** For games of a hundred moves and more. */
private val WideNumberColumn = 34.dp

@Composable
private fun ListCell(line: MoveRow, move: RcMoveItem?, current: Int?, onSelect: (Int) -> Unit, mutesEarlier: Boolean, modifier: Modifier) {
    val colors = RcTheme.colors
    if (move == null) {
        Spacer(modifier)
        return
    }
    if (line.isEarlier) {
        Box(modifier.fillMaxHeight().padding(horizontal = RcSpacing.s8), contentAlignment = Alignment.CenterStart) {
            RcText(
                move.san,
                RcTextRole.Move,
                Modifier.clearAndSetSemantics { contentDescription = "${move.spoken}, before the game" },
                color = if (mutesEarlier) colors.textSoft else colors.sky500,
                maxLines = 1,
            )
        }
        return
    }
    val isCurrent = move.ply == current
    Row(
        modifier
            .fillMaxHeight()
            .clip(RoundedCornerShape(RcRadius.moveCell))
            .background(if (isCurrent) colors.accent else Color.Transparent)
            .clickable(role = Role.Button) { onSelect(move.ply) }
            .semantics {
                contentDescription = move.spoken
                selected = isCurrent
            }
            .padding(horizontal = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(
            move.san,
            RcTextRole.Move,
            Modifier.clearAndSetSemantics { },
            color = if (isCurrent) colors.onAccent else colors.text,
            maxLines = 1,
            softWrap = false,
        )
        move.grade?.let { RcGradeBadge(it, size = RcBoardTokens.badgeList.dp, description = null) }
    }
}

@Composable
private fun GameStartsHere() {
    val warn = RcTheme.colors.warn
    val dashes = Modifier.height(RcStroke.hairline).drawBehind {
        val dash = 4.dp.toPx()
        drawLine(
            warn.copy(alpha = 0.5f),
            Offset(0f, size.height / 2),
            Offset(size.width, size.height / 2),
            size.height,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash)),
        )
    }
    Row(
        Modifier.fillMaxWidth().padding(vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Spacer(Modifier.weight(1f).then(dashes))
        RcText("Game starts here", RcTextRole.Tag, color = warn, maxLines = 1)
        Spacer(Modifier.weight(1f).then(dashes))
    }
}
