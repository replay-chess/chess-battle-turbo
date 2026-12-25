package tech.playchess.replaychess.feature.settings.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.BoardCoords
import tech.playchess.replaychess.core.data.model.BoardInput
import tech.playchess.replaychess.core.data.model.BoardOrientation
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.PieceAnimation
import tech.playchess.replaychess.core.data.model.PieceShadow
import tech.playchess.replaychess.core.data.model.PieceSize
import tech.playchess.replaychess.core.data.model.PremoveMode
import tech.playchess.replaychess.core.designsystem.component.RcSwatchCard
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcShadow
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTheme
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.list.note
import tech.playchess.replaychess.feature.settings.list.title
import tech.playchess.replaychess.feature.settings.ui.LocalSettingsSplit
import tech.playchess.replaychess.feature.settings.ui.PreferencesPage
import tech.playchess.replaychess.feature.settings.ui.SettingsChoice
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch

/** `11` section 5.2. Every control changes the picture above it and every board of the app at once. */
@Composable
internal fun BoardSettings() = PreferencesPage("Board") { prefs, change ->
    val board = prefs.board
    val split = LocalSettingsSplit.current
    SettingsPreview(
        POSITION, UciMove.parse("b7b5"), Square.parse("c4"), if (split) 0.45f else 0.66f,
        "Preview · ${board.theme.title} · Coordinates ${board.coords.key}",
        "Preview on ${board.theme.title}: a position of the Opera Game, with a bishop chosen",
    )
    SettingsGroup("Theme", note = "${board.theme.title}: ${board.theme.note}.") {
        val columns = if (split) 4 else 2
        Column(
            Modifier.padding(top = RcSpacing.s4).selectableGroup(),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            BoardTheme.entries.chunked(columns).forEach { line ->
                Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                    line.forEach { theme ->
                        RcSwatchCard(
                            theme.title, theme == board.theme, { change { it.copy(board = it.board.copy(theme = theme)) } },
                            Modifier.weight(1f).fillMaxHeight().testTag("theme-${theme.key}"),
                        ) { Squares(RcBoardTheme.fromKey(theme.key)) }
                    }
                }
            }
        }
    }
    SettingsGroup("Display") {
        SettingsChoice(
            "Coordinates", listOf(BoardCoords.Off to "Off", BoardCoords.Outside to "Outside", BoardCoords.Inside to "Inside"),
            board.coords, { value -> change { it.copy(board = it.board.copy(coords = value)) } }, note = "Files and ranks on the board",
        )
        SettingsSwitch("Highlight last move", board.lastMove, { on -> change { it.copy(board = it.board.copy(lastMove = on)) } })
        SettingsSwitch(
            "Show legal moves", board.legalMoves, { on -> change { it.copy(board = it.board.copy(legalMoves = on)) } },
            note = "Dots for moves, corners for captures",
        )
        SettingsChoice(
            "Board orientation", listOf(BoardOrientation.Auto to "Flip for Black", BoardOrientation.White to "Always White"),
            board.orientation, { value -> change { it.copy(board = it.board.copy(orientation = value)) } },
            note = "For games you play as Black", last = true,
        )
    }
    SettingsGroup("Moving pieces") {
        SettingsChoice(
            "Move input", listOf(BoardInput.Tap to "Tap", BoardInput.Drag to "Drag", BoardInput.Both to "Both"),
            board.input, { value -> change { it.copy(board = it.board.copy(input = value)) } },
        )
        SettingsChoice(
            "Premoves", listOf(PremoveMode.Off to "Off", PremoveMode.One to "One", PremoveMode.Three to "Up to 3"),
            board.premove, { value -> change { it.copy(board = it.board.copy(premove = value)) } }, note = "Timed games against people only",
        )
        SettingsSwitch(
            "Always promote to a queen", board.autoQueen, { on -> change { it.copy(board = it.board.copy(autoQueen = on)) } },
            note = "Off: choose the piece each time",
        )
        SettingsSwitch(
            "Tap twice to confirm a move", board.tapConfirm, { on -> change { it.copy(board = it.board.copy(tapConfirm = on)) } }, last = true,
        )
    }
}

/** `11` section 5.3. There is one set of pieces (ruling R17), so nothing is chosen here but how it looks. */
@Composable
internal fun PieceSettings() = PreferencesPage("Pieces") { prefs, change ->
    val pieces = prefs.pieces
    val shadow = if (pieces.shadow == PieceShadow.Flat) "Flat" else "Classic"
    SettingsPreview(
        INITIAL_FEN, null, null, if (LocalSettingsSplit.current) 0.45f else 0.66f,
        "Preview · $shadow · ${if (pieces.size == PieceSize.Large) "Large" else "Standard"}", "Preview: the starting position",
    )
    SettingsGroup("Look and feel") {
        SettingsChoice(
            "Piece shadow", listOf(PieceShadow.Classic to "Classic", PieceShadow.Flat to "Flat"),
            pieces.shadow, { value -> change { it.copy(pieces = it.pieces.copy(shadow = value)) } }, note = "Flat drops the lift shadow",
        )
        SettingsChoice(
            "Piece size", listOf(PieceSize.Standard to "Standard", PieceSize.Large to "Large"),
            pieces.size, { value -> change { it.copy(pieces = it.pieces.copy(size = value)) } },
        )
        SettingsChoice(
            "Move animation", listOf(PieceAnimation.Off to "Off", PieceAnimation.Fast to "Fast", PieceAnimation.Normal to "Normal"),
            pieces.animation, { value -> change { it.copy(pieces = it.pieces.copy(animation = value)) } },
        )
        SettingsSwitch(
            "Show material difference", pieces.materialDiff, { on -> change { it.copy(pieces = it.pieces.copy(materialDiff = on)) } },
            note = "Captured pieces and +N beside each player", last = true,
        )
    }
}

/** The board above the controls, drawn with the person's settings, and what it shows in words. */
@Composable
private fun SettingsPreview(fen: String, lastMove: UciMove?, chosen: Square?, share: Float, caption: String, label: String) = Column(
    Modifier.fillMaxWidth(),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) {
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        RcBoardPicture(
            BoardModel(fen, lastMove = lastMove, highlights = if (chosen == null) emptyMap() else mapOf(chosen to RcHighlight.Yellow)),
            label,
            Modifier.width(minOf(maxWidth * share, 300.dp)).aspectRatio(1f).rcShadow(RcShadows.board),
            BoardLook.Live,
        )
    }
    RcText(caption, RcTextRole.Axis, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
}

/** Two ranks of a board in the colours of [theme]. */
@Composable
private fun Squares(theme: RcBoardTheme) = Spacer(
    Modifier.fillMaxWidth().aspectRatio(COLUMNS / 2f).background(theme.lightSquare.centre).drawBehind {
        val side = size.width / COLUMNS
        repeat(2) { rank ->
            repeat(COLUMNS) { file ->
                val corner = Offset(file * side, rank * side)
                val square = if ((file + rank) % 2 == 0) theme.lightSquare else theme.darkSquare
                val fill = Brush.linearGradient(*square.colorStops.toTypedArray(), start = corner, end = corner + Offset(side, side))
                drawRect(fill, corner, Size(side, side))
            }
        }
    },
)

private const val COLUMNS = 6

/** The Opera Game after 9...b5. */
private const val POSITION = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10"
