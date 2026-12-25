package tech.playchess.replaychess.core.board.model

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.Premoves
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTheme
import tech.playchess.replaychess.core.designsystem.generated.RcEndBadge
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade

/** Where each piece may go, for the side that has the input: `Chess.destinations()` or `Premoves.destinations(fen, side)`. */
typealias BoardTargets = Map<Square, List<Square>>

/** Who may touch the board now. */
@Immutable
sealed interface BoardInput {
    /** Watching. Touches do nothing. */
    data object None : BoardInput

    /**
     * Moves are locked for now (the study phase, a pending move): tapping a piece reports [BoardEvent.Locked]. With
     * [draws], a long press draws arrows and marks.
     */
    data class Locked(val draws: Boolean = false) : BoardInput

    /** [side] is to move and may go to these squares. */
    data class Move(val side: Side, val targets: BoardTargets) : BoardInput

    /** It is the opponent's turn; [side] may set a move ahead to these squares. */
    data class Premove(val side: Side, val targets: BoardTargets) : BoardInput
}

@Immutable
data class BoardArrow(val from: Square, val to: Square, val paint: Paint = Paint.Standard) {
    constructor(move: UciMove, paint: Paint = Paint.Standard) : this(move.from, move.to, paint)

    @Immutable
    sealed interface Paint {
        /** The amber of a hint. */
        data object Standard : Paint

        /** An engine line, or a colour that a lesson names. */
        data class Line(val color: RcArrowColor) : Paint

        /** The colour of a move grade, or any other. */
        data class Custom(val color: Color) : Paint
    }
}

/** The badge at the corner of a square. One grade on the board at a time and never during a live game. */
@Immutable
sealed interface BoardBadge {
    val label: String

    data class Grade(val grade: RcMoveGrade) : BoardBadge {
        override val label: String get() = grade.label
    }

    /** On a king when the game is over. The picture follows the king's colour. */
    data class End(val badge: RcEndBadge) : BoardBadge {
        override val label: String get() = badge.label
    }
}

/** A move that is not on the board yet: its piece stands half transparent on the target. */
@Immutable
data class BoardGhost(val piece: Piece, val square: Square)

/** How pieces travel to the next position. */
enum class BoardTransition {
    /** The speed of the person's settings: live games. */
    Normal,

    /** Stepping through a review: 120 ms. */
    Review,

    /** Jump: a new game, a snapshot from the server, a far jump in a move list. */
    None,
}

/** Everything a board shows. Value in, [BoardEvent] out: the board never changes the position by itself. */
@Immutable
data class BoardModel(
    /** Only the first field, the placement, is read. */
    val fen: String,
    /** The side at the bottom. */
    val orientation: Side = Side.WHITE,
    /** Coloured, and the hint for which piece slides. */
    val lastMove: UciMove? = null,
    /** The square of a king in check. */
    val check: Square? = null,
    /** The moves set ahead, in order. Tapping the piece of one cancels them. */
    val premoves: List<UciMove> = emptyList(),
    val ghosts: List<BoardGhost> = ghostsOf(fen, premoves),
    /** Explanations: a wash over the square. */
    val highlights: Map<Square, RcHighlight> = emptyMap(),
    /** Trainer hints and review: an inset ring. */
    val rings: Map<Square, Color> = emptyMap(),
    val arrows: List<BoardArrow> = emptyList(),
    val badges: Map<Square, BoardBadge> = emptyMap(),
    /** 90 % opacity: waiting for the opponent, a finished zone. */
    val isDimmed: Boolean = false,
    val input: BoardInput = BoardInput.None,
    val transition: BoardTransition = BoardTransition.Normal,
) {
    companion object {
        /** Where [premoves] would leave their pieces. */
        fun ghostsOf(fen: String, premoves: List<UciMove>): List<BoardGhost> {
            if (premoves.isEmpty()) return emptyList()
            val after = placementAfter(Fen.placement(fen), premoves)
            return premoves.map { it.to }.distinct().mapNotNull { square -> after[square]?.let { BoardGhost(it, square) } }
        }

        /** Where the pieces of [side] can be sent ahead, after the moves that already wait. */
        fun premoveTargets(fen: String, side: Side, waiting: List<UciMove> = emptyList()): BoardTargets {
            if (waiting.isEmpty()) return Premoves.destinations(fen, side)
            val rows = rows(placementAfter(Fen.placement(fen), waiting))
            return Premoves.destinations("$rows ${fen.substringAfter(' ', "w - - 0 1")}", side)
        }
    }
}

/** What the person did. The board already gave the haptics Select, IllegalMove, Premove and ArrowStart. */
@Immutable
sealed interface BoardEvent {
    /**
     * A legal move, promotion chosen. Show the new position at once; the piece already stands there. When the position
     * does not change, the piece goes back.
     */
    data class Move(val move: UciMove) : BoardEvent

    data class Premove(val move: UciMove) : BoardEvent

    data object PremoveCancelled : BoardEvent

    /** A target that is not legal. The piece shook. */
    data class Illegal(val from: Square, val to: Square) : BoardEvent

    /** A tap on a piece while the input is [BoardInput.Locked]. */
    data class Locked(val square: Square) : BoardEvent

    /** The selected square, null when nothing is selected any more. */
    data class Selected(val square: Square?) : BoardEvent

    data class PromotionOpened(val move: UciMove) : BoardEvent

    /** The pawn is back on its square. */
    data class PromotionCancelled(val square: Square) : BoardEvent
}

/** The person's board and piece settings. The app gives them once at the root, with [LocalBoardStyle]. */
@Immutable
data class BoardStyle(
    val theme: RcBoardTheme = RcBoardTheme.Default,
    val coordinates: Coordinates = Coordinates.Inside,
    val showsLastMove: Boolean = true,
    val showsLegalMoves: Boolean = true,
    val moving: Moving = Moving.Both,
    val autoQueen: Boolean = false,
    /** The first tap on a target marks it, the second plays. */
    val confirmsTaps: Boolean = false,
    val largePieces: Boolean = false,
    val pieceShadows: Boolean = true,
    val slide: Slide = Slide.Normal,
    /** Darker squares in the dark theme. */
    val dimsInDark: Boolean = true,
) {
    /** [key]: the value of the preference on the server. */
    enum class Coordinates(val key: String) { Inside("inside"), Outside("outside"), Off("off") }

    enum class Moving(val key: String) { Both("both"), Click("click"), Drag("drag") }

    enum class Slide(val key: String) { Normal("normal"), Fast("fast"), Off("off") }

    companion object {
        /** From the values of the preferences. An unknown one reads as the default. */
        fun of(
            theme: String,
            coordinates: String,
            lastMove: Boolean,
            legalMoves: Boolean,
            input: String,
            autoQueen: Boolean,
            tapConfirm: Boolean,
            pieceSize: String,
            pieceShadow: String,
            pieceAnimation: String,
            dimInDark: Boolean,
        ) = BoardStyle(
            theme = RcBoardTheme.fromKey(theme),
            coordinates = Coordinates.entries.firstOrNull { it.key == coordinates } ?: Coordinates.Inside,
            showsLastMove = lastMove,
            showsLegalMoves = legalMoves,
            moving = Moving.entries.firstOrNull { it.key == input } ?: Moving.Both,
            autoQueen = autoQueen,
            confirmsTaps = tapConfirm,
            largePieces = pieceSize == "large",
            pieceShadows = pieceShadow != "flat",
            slide = Slide.entries.firstOrNull { it.key == pieceAnimation } ?: Slide.Normal,
            dimsInDark = dimInDark,
        )
    }
}

val LocalBoardStyle = staticCompositionLocalOf { BoardStyle() }

/** Which family of colours a board has. */
enum class BoardLook {
    /** The theme of the person's settings, with bevelled squares: games, review, training. */
    Live,

    /** Flat paper colours with coordinates: lessons and articles. */
    Lesson,

    /** Flat, without coordinates, larger pieces: 44 to 120 in lists. */
    Mini,
}

/** The pieces after [moves], whatever the rules say about them. */
internal fun placementAfter(placement: Map<Square, Piece>, moves: List<UciMove>): Map<Square, Piece> {
    if (moves.isEmpty()) return placement
    val pieces = placement.toMutableMap()
    moves.forEach { move ->
        val piece = pieces.remove(move.from) ?: return@forEach
        pieces[move.to] = move.promotion?.let { Piece(piece.side, it) } ?: piece
    }
    return pieces
}

private fun rows(placement: Map<Square, Piece>): String = (0..7).joinToString("/") { row ->
    buildString {
        var empty = 0
        for (file in 0..7) {
            val piece = placement[Square(row * 8 + file)]
            if (piece == null) {
                empty++
            } else {
                if (empty > 0) append(empty)
                empty = 0
                append(piece.fenLetter)
            }
        }
        if (empty > 0) append(empty)
    }
}
