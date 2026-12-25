package tech.playchess.replaychess.feature.train

import androidx.compose.ui.graphics.Color
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.DrillRun
import tech.playchess.replaychess.core.chess.train.Exercise
import tech.playchess.replaychess.core.chess.train.ExerciseKind
import tech.playchess.replaychess.core.chess.train.ExerciseMark
import tech.playchess.replaychess.core.chess.train.ExerciseView
import tech.playchess.replaychess.core.chess.train.ExerciseWords
import tech.playchess.replaychess.core.chess.train.SolvedBadge
import tech.playchess.replaychess.core.data.model.ItemKind
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.data.model.TrainItem
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade

/** What the board and its rules need of an item. Null for an item that this runner does not play. */
internal fun TrainItem.exercise(): Exercise? {
    val kind = when (kind) {
        ItemKind.Mistake -> ExerciseKind.MISTAKE
        ItemKind.ReviewPosition -> ExerciseKind.REVIEW_POSITION
        ItemKind.Puzzle -> ExerciseKind.PUZZLE
        ItemKind.OpeningLine, ItemKind.Unknown -> return null
    }
    return Exercise(
        id = itemId,
        kind = kind,
        fen = fen,
        setup = setup.firstOrNull(),
        solution = solution,
        accept = accept,
        lastMove = lastMove?.squares,
        rating = rating,
        gameMove = context?.playedUci,
        words = ExerciseWords(text.hint, text.stepHints, text.correct, text.wrongGameMove, text.verified),
        isScheduled = preview != null,
        isSecondPass = pass > 1,
    )
}

/** The copy that comes back after Again: `packages/training/src/grade.ts`. */
internal fun TrainItem.secondPass(id: String): TrainItem = copy(itemId = id, pass = 2, preview = previewAfterAgain, previewAfterAgain = null)

internal val SquarePair.squares: Pair<Square, Square>?
    get() = Square.parse(from)?.let { a -> Square.parse(to)?.let { b -> a to b } }

/** The trainer's marks in the board's words (07 section 7.5). */
internal object TrainerBoard {
    fun of(view: ExerciseView, orientation: Side, jumps: Boolean): BoardModel = BoardModel(
        fen = view.fen,
        orientation = orientation,
        lastMove = view.lastMove?.move,
        check = view.checkSquare,
        highlights = view.marks.mapValues { (_, mark) ->
            when (mark) {
                ExerciseMark.WRONG_FROM, ExerciseMark.WRONG_TO -> RcHighlight.Red
                ExerciseMark.SOLVED -> RcHighlight.Green
                ExerciseMark.SHOWN -> RcHighlight.Blue
            }
        },
        rings = listOfNotNull(view.hintRing).associateWith { Color(ExerciseView.HINT_RING_COLOR) },
        arrows = listOfNotNull(view.hintArrow?.hint),
        badges = listOfNotNull(view.badge).associate { (square, badge) ->
            square to BoardBadge.Grade(if (badge == SolvedBadge.BEST) RcMoveGrade.Best else RcMoveGrade.Good)
        },
        input = input(view.fen, view.mover),
        transition = if (jumps) BoardTransition.None else BoardTransition.Normal,
    )

    fun of(run: DrillRun, jumps: Boolean): BoardModel {
        val wrong = run.wrong
        return BoardModel(
            fen = wrong?.fen ?: run.fen,
            orientation = run.line.side,
            lastMove = wrong?.let { UciMove(it.from, it.to) } ?: run.lastMove?.move,
            check = wrong?.checkSquare,
            highlights = if (wrong == null) emptyMap() else mapOf(wrong.from to RcHighlight.Red, wrong.to to RcHighlight.Red),
            arrows = listOfNotNull(run.arrow?.hint),
            input = input(run.fen, run.mover),
            transition = if (jumps) BoardTransition.None else BoardTransition.Normal,
        )
    }

    /** Nothing can be set ahead: the answer of the opponent comes in half a second. */
    private fun input(fen: String, mover: Side?): BoardInput {
        if (mover == null) return BoardInput.Locked()
        val chess = try {
            Chess(fen)
        } catch (_: FenException) {
            return BoardInput.Locked()
        }
        return BoardInput.Move(mover, chess.destinations())
    }

    private val Pair<Square, Square>.move: UciMove get() = UciMove(first, second)
    private val Pair<Square, Square>.hint: BoardArrow
        get() = BoardArrow(first, second, BoardArrow.Paint.Custom(Color(ExerciseView.HINT_ARROW_COLOR)))
}
