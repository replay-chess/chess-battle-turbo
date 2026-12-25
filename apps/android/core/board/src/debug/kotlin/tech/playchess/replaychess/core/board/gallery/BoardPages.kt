package tech.playchess.replaychess.core.board.gallery

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.board.RcPieceImage
import tech.playchess.replaychess.core.board.game.RcMoveField
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTheme
import tech.playchess.replaychess.core.designsystem.generated.RcEndBadge
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

private const val OPERA = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10"
private const val PROMOTIONS = "3r3k/2P1P1P1/8/8/8/8/1p3p2/R3K2R w KQ - 0 1"

private fun move(text: String) = checkNotNull(UciMove.parse(text))

private fun square(name: String) = checkNotNull(Square.parse(name))

/** You are at the bottom; the other side answers by itself, so that moves ahead can be tried. */
@Composable
internal fun BoardPage() {
    var start by remember { mutableStateOf(OPERA) }
    var side by remember { mutableStateOf(Side.WHITE) }
    var fen by remember(start) { mutableStateOf(start) }
    var last by remember(start) { mutableStateOf<UciMove?>(null) }
    var ahead by remember(start) { mutableStateOf(emptyList<UciMove>()) }
    var said by remember { mutableStateOf("Play a move") }
    val chess = remember(fen) { Chess(fen) }
    val turn = chess.turn
    fun play(move: UciMove) {
        val copy = Chess(fen)
        if (copy.play(move) == null) return
        last = move
        fen = copy.fen
    }
    LaunchedEffect(fen, side) {
        if (turn == side) {
            val next = ahead.firstOrNull() ?: return@LaunchedEffect
            delay(80)
            if (chess.destinations()[next.from].orEmpty().contains(next.to)) {
                ahead = ahead.drop(1)
                play(next)
            } else {
                ahead = emptyList()
            }
        } else {
            delay(2_500)
            chess.destinations().flatMap { (from, targets) -> targets.map { UciMove(from, it) } }
                .firstOrNull { Chess(fen).play(it) != null }
                ?.let(::play)
        }
    }
    val model = BoardModel(
        fen = fen,
        orientation = side,
        lastMove = last,
        check = if (chess.isCheck) chess.king(turn) else null,
        premoves = ahead,
        input = if (turn == side) BoardInput.Move(side, chess.destinations()) else BoardInput.Premove(side, BoardModel.premoveTargets(fen, side, ahead)),
    )
    RcBoard(model, Modifier.fillMaxWidth()) { event ->
        when (event) {
            is BoardEvent.Move -> play(event.move)
            is BoardEvent.Premove -> ahead = ahead + event.move
            BoardEvent.PremoveCancelled -> ahead = emptyList()
            else -> Unit
        }
        if (event !is BoardEvent.Selected) said = event.toString()
    }
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        RcText(said, RcTextRole.Move, maxLines = 1)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            RcButton("Flip", { side = side.opposite }, variant = RcButtonVariant.Secondary)
            RcButton("Promotions", { start = PROMOTIONS }, variant = RcButtonVariant.Secondary)
            RcButton("Opera Game", { start = OPERA }, variant = RcButtonVariant.Secondary)
        }
        RcMoveField(fen, ::play)
    }
}

@Composable
internal fun BoardStatesPage() {
    Part("Check, last move, highlights", edgeToEdge = true) {
        RcBoard(
            BoardModel(
                "rnb1kbnr/pppp1ppp/8/4p3/5PPq/8/PPPPP2P/RNBQKBNR w KQkq - 1 3",
                lastMove = move("d8h4"),
                check = square("e1"),
                highlights = RcHighlight.entries.mapIndexed { index, color -> square("${'a' + index}3") to color }.toMap(),
            ),
            Modifier.fillMaxWidth(),
        )
    }
    Part("Arrows, rings, a grade", edgeToEdge = true) {
        RcBoard(
            BoardModel(
                OPERA,
                lastMove = move("b7b5"),
                arrows = listOf(
                    BoardArrow(square("c3"), square("b5")),
                    BoardArrow(square("c4"), square("f7"), BoardArrow.Paint.Line(RcArrowColor.Pv1)),
                    BoardArrow(square("a1"), square("d1"), BoardArrow.Paint.Line(RcArrowColor.Pv2)),
                    BoardArrow(square("g5"), square("g6"), BoardArrow.Paint.Custom(RcMoveGrade.Blunder.color)),
                ),
                rings = mapOf(square("e5") to RcTheme.colors.warn, square("b3") to RcTheme.colors.good),
                badges = mapOf(square("b5") to BoardBadge.Grade(RcMoveGrade.Mistake)),
            ),
            Modifier.fillMaxWidth(),
        )
    }
    Part("Checkmate, from Black’s side", edgeToEdge = true) {
        RcBoard(
            BoardModel(
                "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17",
                orientation = Side.BLACK,
                lastMove = move("d1d8"),
                check = square("e8"),
                badges = mapOf(square("e8") to BoardBadge.End(RcEndBadge.Mate), square("c1") to BoardBadge.End(RcEndBadge.Win)),
            ),
            Modifier.fillMaxWidth(),
        )
    }
    Part("Moves ahead, dimmed", edgeToEdge = true) {
        RcBoard(
            BoardModel(OPERA.replace(" w ", " b "), premoves = listOf(move("c3b5"), move("e1c1")), isDimmed = true),
            Modifier.fillMaxWidth(),
        )
    }
    Part("A position that cannot be drawn, and loading", edgeToEdge = true) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RcBoard(BoardModel("not a position"), Modifier.weight(1f))
            RcSkeletonBoard(Modifier.weight(1f))
        }
    }
}

@Composable
internal fun BoardThemesPage() {
    val model = BoardModel(OPERA, lastMove = move("b7b5"))
    RcBoardTheme.entries.chunked(2).forEach { pair ->
        Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            pair.forEach { theme ->
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    CompositionLocalProvider(LocalBoardStyle provides BoardStyle(theme = theme)) { RcBoard(model, Modifier.fillMaxWidth()) }
                    RcText(theme.label, RcTextRole.Ui)
                }
            }
        }
    }
    Part("Coordinates outside", edgeToEdge = true) {
        CompositionLocalProvider(LocalBoardStyle provides BoardStyle(coordinates = BoardStyle.Coordinates.Outside)) { RcBoard(model, Modifier.fillMaxWidth()) }
    }
    Part("No coordinates, large flat pieces", edgeToEdge = true) {
        CompositionLocalProvider(
            LocalBoardStyle provides BoardStyle(coordinates = BoardStyle.Coordinates.Off, largePieces = true, pieceShadows = false),
        ) { RcBoard(model, Modifier.fillMaxWidth()) }
    }
    Part("Lesson") { RcBoardPicture(model, "Opera Game after 9...b5", Modifier.fillMaxWidth(), BoardLook.Lesson) }
}

@Composable
internal fun MiniBoardsPage() {
    Part("In lists") {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            listOf(44, 56, 72, 96, 120).forEach { RcMiniBoard(OPERA, "Opera Game", size = it.dp, lastMove = move("b7b5")) }
            RcMiniBoard(OPERA, "Opera Game from Black’s side", orientation = Side.BLACK, size = 96.dp)
        }
    }
    Part("Pieces") {
        listOf(16, 24, 44, 72).forEach { size ->
            Row {
                Side.entries.forEach { side -> PieceKind.entries.forEach { RcPieceImage(Piece(side, it), size.coerceAtMost(28).dp) } }
            }
        }
        Row { PieceKind.entries.forEach { RcPieceImage(Piece(Side.WHITE, it), 56.dp) } }
        Row { PieceKind.entries.forEach { RcPieceImage(Piece(Side.BLACK, it), 56.dp) } }
    }
}
