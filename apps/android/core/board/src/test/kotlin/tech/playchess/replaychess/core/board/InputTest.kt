package tech.playchess.replaychess.core.board

import tech.playchess.replaychess.core.board.input.Action
import tech.playchess.replaychess.core.board.input.BoardLogic
import tech.playchess.replaychess.core.board.input.Mode
import tech.playchess.replaychess.core.board.input.Selection
import tech.playchess.replaychess.core.board.input.toggleArrow
import tech.playchess.replaychess.core.board.input.toggleMark
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardGhost
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTargets
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import kotlin.test.Test
import kotlin.test.assertEquals

/** The cases of `apps/web/components/board/logic.test.ts`. */
class InputTest {
    private val start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

    private fun sq(name: String) = Square.of(name)

    private fun table(vararg rows: Pair<String, String>): BoardTargets =
        rows.associate { (from, to) -> sq(from) to to.split(' ').map(::sq) }

    private fun logic(input: BoardInput, fen: String = start, premoves: List<UciMove> = emptyList()) =
        BoardLogic(Fen.placement(fen), input, premoves)

    private fun picked(square: String, mode: Mode = Mode.Move) = Selection(sq(square), mode)

    private val opening = logic(BoardInput.Move(Side.WHITE, table("e2" to "e3 e4", "g1" to "f3 h3")))

    @Test
    fun aTapPicksAPieceOfTheMover() {
        assertEquals(Action.Select(picked("e2")), opening.tap(sq("e2"), null))
        assertEquals(Action.None, opening.tap(sq("e7"), null))
        assertEquals(Action.None, opening.tap(sq("e4"), null))
    }

    @Test
    fun aTapOnATargetPlays() {
        assertEquals(Action.Play(sq("e2"), sq("e4"), Mode.Move, false), opening.tap(sq("e4"), picked("e2")))
    }

    @Test
    fun aTapElsewhereLetsGoOrPicksAnother() {
        assertEquals(Action.Deselect, opening.tap(sq("e2"), picked("e2")))
        assertEquals(Action.Deselect, opening.tap(sq("e5"), picked("e2")))
        assertEquals(Action.Select(picked("g1")), opening.tap(sq("g1"), picked("e2")))
        assertEquals(Action.Illegal(sq("e2"), sq("e7")), opening.tap(sq("e7"), picked("e2")))
    }

    @Test
    fun aSelectionWhosePieceIsGoneCountsAsNone() {
        val after = logic(BoardInput.Move(Side.WHITE, table()), "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1")
        assertEquals(Action.None, after.tap(sq("e3"), picked("e2")))
    }

    @Test
    fun aDropPlaysShakesOrFallsBack() {
        assertEquals(Action.Play(sq("g1"), sq("f3"), Mode.Move, false), opening.drop(sq("f3"), picked("g1")))
        assertEquals(Action.Illegal(sq("g1"), sq("g4")), opening.drop(sq("g4"), picked("g1")))
        assertEquals(Action.None, opening.drop(sq("g1"), picked("g1")))
        assertEquals(Action.None, opening.drop(null, picked("g1")))
    }

    @Test
    fun aPawnOnItsLastRankPromotes() {
        val logic = logic(BoardInput.Move(Side.WHITE, table("b7" to "b8")), "8/1P3k2/8/8/8/8/8/4K3 w - - 0 1")
        assertEquals(Action.Play(sq("b7"), sq("b8"), Mode.Move, true), logic.tap(sq("b8"), picked("b7")))
    }

    @Test
    fun aMoveAheadOfTheTurn() {
        val waiting = logic(BoardInput.Premove(Side.WHITE, table("g1" to "f3 h3 e2")))
        assertEquals(Action.Select(picked("g1", Mode.Premove)), waiting.tap(sq("g1"), null))
        assertEquals(Action.Play(sq("g1"), sq("f3"), Mode.Premove, false), waiting.tap(sq("f3"), picked("g1", Mode.Premove)))
        val queued = logic(BoardInput.Premove(Side.WHITE, table()), premoves = listOf(UciMove.parse("g1f3")!!))
        assertEquals(Action.CancelPremove, queued.tap(sq("g1"), null))
        val myTurn = logic(BoardInput.Move(Side.WHITE, table("g1" to "f3")))
        assertEquals(Action.Play(sq("g1"), sq("f3"), Mode.Move, false), myTurn.tap(sq("f3"), picked("g1", Mode.Premove)))
    }

    @Test
    fun aLockedBoardSaysSo() {
        assertEquals(Action.Locked, logic(BoardInput.Locked()).tap(sq("e2"), null))
        assertEquals(Action.None, logic(BoardInput.Locked()).tap(sq("e4"), null))
        assertEquals(Action.None, logic(BoardInput.None).tap(sq("e2"), null))
    }

    @Test
    fun theSameArrowAgainTakesItAway() {
        val green = BoardArrow(sq("e2"), sq("e4"), BoardArrow.Paint.Line(RcArrowColor.Pv1))
        val red = green.copy(paint = BoardArrow.Paint.Line(RcArrowColor.Pv5))
        assertEquals(listOf(green), toggleArrow(emptyList(), green))
        assertEquals(emptyList(), toggleArrow(listOf(green), green))
        assertEquals(listOf(red), toggleArrow(listOf(green), red))
    }

    @Test
    fun theSameMarkAgainTakesItAway() {
        val marked = toggleMark(emptyMap(), sq("e4"), "green")
        assertEquals(mapOf(sq("e4") to "green"), marked)
        assertEquals(emptyMap(), toggleMark(marked, sq("e4"), "green"))
        assertEquals(mapOf(sq("e4") to "red"), toggleMark(marked, sq("e4"), "red"))
    }

    @Test
    fun aSecondMoveAheadStartsWhereTheFirstEnds() {
        val waiting = listOf(UciMove.parse("g1f3")!!)
        val knight = Piece(Side.WHITE, PieceKind.KNIGHT)
        assertEquals(listOf(BoardGhost(knight, sq("f3"))), BoardModel(start, premoves = waiting).ghosts)
        val targets = BoardModel.premoveTargets(start, Side.WHITE, waiting)
        assertEquals(true, sq("e5") in targets.getValue(sq("f3")))
        assertEquals(null, targets[sq("g1")])
        val logic = logic(BoardInput.Premove(Side.WHITE, targets), premoves = waiting)
        assertEquals(Action.Select(picked("f3", Mode.Premove)), logic.tap(sq("f3"), null))
        assertEquals(Action.Play(sq("f3"), sq("e5"), Mode.Premove, false), logic.tap(sq("e5"), picked("f3", Mode.Premove)))
    }

    @Test
    fun ghostsFollowOnePieceToItsLastSquare() {
        val moves = listOf("g1f3", "f3e5", "e2e4").map { UciMove.parse(it)!! }
        assertEquals(listOf(sq("e5"), sq("e4")), BoardModel.ghostsOf(start, moves).map { it.square })
    }
}
