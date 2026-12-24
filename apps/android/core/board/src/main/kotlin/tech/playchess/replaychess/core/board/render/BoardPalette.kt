package tech.playchess.replaychess.core.board.render

import androidx.compose.ui.graphics.Color
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcInsetShadow
import tech.playchess.replaychess.core.designsystem.generated.RcSquareGradient

/** The colours of a board, worked out for one theme. */
internal data class BoardPalette(
    val light: SquarePaint,
    val dark: SquarePaint,
    val coordinateOnLight: Color,
    val coordinateOnDark: Color,
    val lastMoveOnLight: Color,
    val lastMoveOnDark: Color,
    val selection: Color,
    /** Null: the selected square has a fill and no frame. */
    val selectionRing: Color?,
    val pieceScale: Float,
    val pieceShadows: Boolean,
    val isDark: Boolean,
) {
    companion object {
        fun of(look: BoardLook, style: BoardStyle, isDark: Boolean): BoardPalette =
            if (look == BoardLook.Live) live(style, isDark) else flat(look == BoardLook.Mini, style, isDark)

        private fun live(style: BoardStyle, isDark: Boolean): BoardPalette {
            val theme = style.theme
            val dim = if (isDark && style.dimsInDark) RcBoardTokens.dimInDark else 1f
            return BoardPalette(
                light = SquarePaint(theme.lightSquare, RcBoardTokens.bevelLight).dimmed(dim),
                dark = SquarePaint(theme.darkSquare, RcBoardTokens.bevelDark).dimmed(dim),
                coordinateOnLight = theme.coordinateOnLight,
                coordinateOnDark = theme.coordinateOnDark,
                lastMoveOnLight = theme.lastMoveOnLight.resolve(isDark),
                lastMoveOnDark = theme.lastMoveOnDark.resolve(isDark),
                selection = RcBoardTokens.selection.resolve(isDark),
                selectionRing = RcBoardTokens.selectionRing.resolve(isDark),
                pieceScale = if (style.largePieces) RcBoardTokens.pieceScaleLarge else RcBoardTokens.pieceScale,
                pieceShadows = style.pieceShadows,
                isDark = isDark,
            )
        }

        private fun flat(isMini: Boolean, style: BoardStyle, isDark: Boolean): BoardPalette {
            val last = RcBoardTokens.miniLastMove.resolve(isDark)
            return BoardPalette(
                light = SquarePaint(RcBoardTokens.miniLight.resolve(isDark)),
                dark = SquarePaint(RcBoardTokens.miniDark.resolve(isDark)),
                coordinateOnLight = RcBoardTokens.lessonCoordOnLight.resolve(isDark),
                coordinateOnDark = RcBoardTokens.lessonCoordOnDark.resolve(isDark),
                lastMoveOnLight = last,
                lastMoveOnDark = last,
                selection = RcBoardTokens.lessonSelection.resolve(isDark),
                selectionRing = null,
                pieceScale = if (isMini) RcBoardTokens.pieceScaleMini else RcBoardTokens.pieceScale,
                pieceShadows = !isMini && style.pieceShadows,
                isDark = isDark,
            )
        }
    }
}

/** How one square is painted: a gradient from corner to corner, and soft edges. */
internal data class SquarePaint(val gradient: RcSquareGradient, val bevel: List<RcInsetShadow>) {
    constructor(flat: Color) : this(RcSquareGradient(flat, flat), emptyList())

    /** The brightness of the whole square, its edges too. */
    fun dimmed(by: Float): SquarePaint = if (by == 1f) {
        this
    } else {
        SquarePaint(
            RcSquareGradient(gradient.edge.dimmed(by), gradient.centre.dimmed(by)),
            bevel.map { it.copy(color = it.color.dimmed(by)) },
        )
    }

    private fun Color.dimmed(by: Float) = copy(red = red * by, green = green * by, blue = blue * by)
}
