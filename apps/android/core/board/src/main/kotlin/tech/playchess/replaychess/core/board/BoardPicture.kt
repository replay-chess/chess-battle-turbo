package tech.playchess.replaychess.core.board

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.board.model.isDrawablePlacement
import tech.playchess.replaychess.core.board.render.still
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.min

/**
 * A board that nobody touches: rows of a list, cards, articles, share pictures. It has no state and one element for TalkBack.
 *
 * @param label "Kasparov vs Topalov, after 23...Qd6. White to move."
 */
@Composable
fun RcBoardPicture(model: BoardModel, label: String, modifier: Modifier = Modifier, look: BoardLook = BoardLook.Lesson) {
    val described = modifier.clearAndSetSemantics {
        contentDescription = label
        role = Role.Image
    }
    if (!isDrawablePlacement(model.fen)) {
        BoardUnavailable(described)
        return
    }
    val style = LocalBoardStyle.current
    var side by remember { mutableIntStateOf(0) }
    val shown by rememberUpdatedState(model)
    val placement = remember(model.fen) { Fen.placement(model.fen) }
    val pieces by rememberUpdatedState(placement)
    val pen by rememberPen(look, style, { shown.orientation }, { side })
    val measurer = rememberTextMeasurer(cacheSize = 32)
    val soft = RcTheme.colors.textSoft
    val coordinates by remember(look, style, soft) { derivedStateOf { pen?.coordinates(measurer, look, style.coordinates, soft) } }
    val margin = if (look != BoardLook.Mini && style.coordinates == BoardStyle.Coordinates.Outside) RcBoardTokens.coordinateOutsideMargin.dp else 0.dp
    Layout(
        modifier = described.aspectRatio(1f),
        content = {
            Box {
                Spacer(Modifier.matchParentSize().drawBehind { pen?.run { still(shown, pieces, style, look, coordinates) } })
                Badges(model, placement) { side }
            }
        },
    ) { measurables, constraints ->
        val room = min(constraints.maxWidth, constraints.maxHeight)
        side = RcBoardTokens.squareSidePx((room - 2 * margin.roundToPx()).toFloat()).toInt().coerceAtLeast(1)
        val board = measurables.first().measure(Constraints.fixed(side * 8, side * 8))
        layout(constraints.maxWidth, constraints.maxHeight) {
            board.place((constraints.maxWidth - board.width) / 2, (constraints.maxHeight - board.height) / 2)
        }
    }
}

/** The board of lists: 44 to 120, 56 when nothing else is said. */
@Composable
fun RcMiniBoard(
    fen: String,
    label: String,
    modifier: Modifier = Modifier,
    orientation: Side = Side.WHITE,
    lastMove: UciMove? = null,
    size: Dp = RcBoardTokens.miniDefault.dp,
) {
    val side = size.coerceIn(RcBoardTokens.miniMin.dp, RcBoardTokens.miniMax.dp)
    RcBoardPicture(BoardModel(fen, orientation, lastMove), label, modifier.size(side), BoardLook.Mini)
}
