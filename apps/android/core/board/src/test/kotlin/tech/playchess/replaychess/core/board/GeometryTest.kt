package tech.playchess.replaychess.core.board

import tech.playchess.replaychess.core.board.model.BoardPoint
import tech.playchess.replaychess.core.board.model.Cell
import tech.playchess.replaychess.core.board.model.arrowShape
import tech.playchess.replaychess.core.board.model.badgeOrigin
import tech.playchess.replaychess.core.board.model.cell
import tech.playchess.replaychess.core.board.model.isDrawablePlacement
import tech.playchess.replaychess.core.board.model.squareAt
import tech.playchess.replaychess.core.board.model.squareAtPoint
import tech.playchess.replaychess.core.board.model.step
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Side.BLACK
import tech.playchess.replaychess.core.chess.rules.Side.WHITE
import tech.playchess.replaychess.core.chess.rules.Square
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The cases of `apps/web/components/board/geometry.test.ts` and `StaticBoard.test.ts`. */
class GeometryTest {
    private fun sq(name: String) = Square.of(name)

    @Test
    fun squaresHaveTheirPlaceForBothSides() {
        assertEquals(Cell(0, 0), sq("a8").cell(WHITE))
        assertEquals(Cell(7, 7), sq("h1").cell(WHITE))
        assertEquals(Cell(4, 4), sq("e4").cell(WHITE))
        assertEquals(Cell(0, 0), sq("h1").cell(BLACK))
        assertEquals(Cell(7, 7), sq("a8").cell(BLACK))
        assertEquals(Cell(3, 3), sq("e4").cell(BLACK))
    }

    @Test
    fun everySquareIsFoundAgainUnderItsMiddle() {
        for (side in Side.entries) {
            for (square in Square.all) {
                val (col, row) = square.cell(side)
                assertEquals(square, squareAt(col, row, side))
                assertEquals(square, squareAtPoint((col + 0.5f) / 8, (row + 0.5f) / 8, side))
            }
        }
    }

    @Test
    fun outsideIsNoSquare() {
        assertNull(squareAtPoint(-0.01f, 0.5f, WHITE))
        assertNull(squareAtPoint(0.5f, 1f, WHITE))
        assertNull(squareAtPoint(Float.NaN, 0.5f, WHITE))
    }

    @Test
    fun arrowKeysFollowTheScreen() {
        assertEquals(sq("e3"), sq("e2").step(0, -1, WHITE))
        assertEquals(sq("e1"), sq("e2").step(0, -1, BLACK))
        assertEquals(sq("f2"), sq("e2").step(1, 0, WHITE))
        assertEquals(sq("d2"), sq("e2").step(1, 0, BLACK))
        assertEquals(sq("a8"), sq("a8").step(0, -1, WHITE))
    }

    @Test
    fun aKnightArrowGoesAlongItsLongLegFirst() {
        val knight = arrowShape(sq("g1"), sq("f3"), WHITE)!!
        assertEquals(3, knight.shaft.size)
        assertEquals(BoardPoint(650f, 550f), knight.shaft[1])
        assertEquals(2, arrowShape(sq("e2"), sq("e4"), WHITE)!!.shaft.size)
        assertNull(arrowShape(sq("e2"), sq("e2"), WHITE))
    }

    @Test
    fun anArrowTurnsWithTheBoard() {
        assertEquals(450f, arrowShape(sq("e2"), sq("e4"), WHITE)!!.shaft.first().x)
        assertEquals(350f, arrowShape(sq("e2"), sq("e4"), BLACK)!!.shaft.first().x)
    }

    @Test
    fun theHeadOfAnArrowStartsWhereTheShaftEnds() {
        val arrow = arrowShape(sq("e2"), sq("e4"), WHITE)!!
        // e4 is at y 450, the tip 14 before its middle, the base 42 behind the tip, 26 to each side.
        assertEquals(BoardPoint(450f, 464f), arrow.tip)
        assertEquals(BoardPoint(450f, 506f), arrow.shaft.last())
        assertEquals(setOf(424f, 476f), setOf(arrow.baseLeft.x, arrow.baseRight.x))
    }

    @Test
    fun badgesHangOverTheCornerAndStayInside() {
        assertPoint(59.375f, 48.875f, badgeOrigin(sq("e4"), WHITE))
        assertPoint(95.75f, 0f, badgeOrigin(sq("h8"), WHITE))
        assertPoint(95.75f, 0f, badgeOrigin(sq("a1"), BLACK))
    }

    /** The web counts in per cent of the board, we count in squares. */
    private fun assertPoint(left: Float, top: Float, actual: BoardPoint) {
        assertEquals(left, actual.x * 12.5f, 0.001f)
        assertEquals(top, actual.y * 12.5f, 0.001f)
    }

    @Test
    fun brokenPositionsAreNotDrawn() {
        listOf(
            "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
            "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        ).forEach { assertTrue(isDrawablePlacement(it), it) }
        listOf(
            "",
            "not a fen",
            "8/8/8/8/8/8/8 w - - 0 1",
            "9/8/8/8/8/8/8/8 w",
            "44/8/8/8/8/8/8/8 w",
            "rnbqkbnrr/8/8/8/8/8/8/8 w",
            "x7/8/8/8/8/8/8/8 w",
        ).forEach { assertFalse(isDrawablePlacement(it), it) }
    }
}
