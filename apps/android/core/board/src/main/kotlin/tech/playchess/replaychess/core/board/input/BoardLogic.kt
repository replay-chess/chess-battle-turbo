package tech.playchess.replaychess.core.board.input

import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.placementAfter
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove

internal enum class Mode { Move, Premove }

internal data class Selection(val square: Square, val mode: Mode)

internal sealed interface Action {
    data object None : Action

    data class Select(val selection: Selection) : Action

    data object Deselect : Action

    data class Play(val from: Square, val to: Square, val mode: Mode, val promotes: Boolean) : Action

    data class Illegal(val from: Square, val to: Square) : Action

    data object CancelPremove : Action

    data object Locked : Action
}

/** What a tap or a drop means, `logic.ts` of the web: pure, so that it is tested without a screen. */
internal class BoardLogic(
    private val placement: Map<Square, Piece>,
    private val input: BoardInput,
    private val premoves: List<UciMove> = emptyList(),
) {
    /** What can be picked up. A second move ahead starts where the first one ends. */
    val pieces: Map<Square, Piece> = if (input is BoardInput.Premove) placementAfter(placement, premoves) else placement

    /** How the piece on [square] can be picked up now. Null: not at all. */
    fun mode(square: Square): Mode? = when (input) {
        is BoardInput.Move -> Mode.Move.takeIf { pieces[square]?.side == input.side }
        is BoardInput.Premove -> Mode.Premove.takeIf { pieces[square]?.side == input.side }
        BoardInput.None, is BoardInput.Locked -> null
    }

    /** The selection as it stands now: the turn may have passed since the piece was picked. */
    fun current(selection: Selection?): Selection? =
        selection?.let { mode(it.square) }?.let { Selection(selection.square, it) }

    fun targets(selection: Selection?): List<Square> {
        val square = current(selection)?.square ?: return emptyList()
        return when (input) {
            is BoardInput.Move -> input.targets[square]
            is BoardInput.Premove -> input.targets[square]
            else -> null
        }.orEmpty()
    }

    fun tap(square: Square, selected: Selection?): Action {
        val selection = current(selected)
        if (premoves.any { it.from == square } && (selection == null || selection.square == square)) return Action.CancelPremove
        val mode = mode(square)
        if (selection == null) {
            return when {
                mode != null -> Action.Select(Selection(square, mode))
                input is BoardInput.Locked && square in placement -> Action.Locked
                else -> Action.None
            }
        }
        return when {
            square == selection.square -> Action.Deselect
            square in targets(selection) -> play(selection, square)
            mode != null -> Action.Select(Selection(square, mode))
            square in placement -> Action.Illegal(selection.square, square)
            else -> Action.Deselect
        }
    }

    /** The end of a drag. [square] null: outside the board. */
    fun drop(square: Square?, selected: Selection?): Action {
        val selection = current(selected)
        return when {
            selection == null || square == null || square == selection.square -> Action.None
            square in targets(selection) -> play(selection, square)
            else -> Action.Illegal(selection.square, square)
        }
    }

    private fun play(selection: Selection, to: Square) =
        Action.Play(selection.square, to, selection.mode, promotes(selection.square, to))

    private fun promotes(from: Square, to: Square): Boolean {
        val piece = pieces[from] ?: return false
        return piece.kind == PieceKind.PAWN && to.rank == (if (piece.side == Side.WHITE) 7 else 0)
    }
}

/** The same arrow again takes it away, another colour replaces it. */
internal fun toggleArrow(arrows: List<BoardArrow>, arrow: BoardArrow): List<BoardArrow> {
    val same = arrows.firstOrNull { it.from == arrow.from && it.to == arrow.to } ?: return arrows + arrow
    return if (same.paint == arrow.paint) arrows - same else arrows.map { if (it === same) arrow else it }
}

internal fun <T> toggleMark(marks: Map<Square, T>, square: Square, mark: T): Map<Square, T> =
    if (marks[square] == mark) marks - square else marks + (square to mark)
