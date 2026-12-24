package tech.playchess.replaychess.core.board

import tech.playchess.replaychess.core.board.game.LowTimeAlarm
import tech.playchess.replaychess.core.board.game.RcMoveItem
import tech.playchess.replaychess.core.board.game.moveOf
import tech.playchess.replaychess.core.board.game.moveRows
import tech.playchess.replaychess.core.board.game.spokenTime
import tech.playchess.replaychess.core.board.game.untilNextText
import tech.playchess.replaychess.core.chess.clock.ClockText
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull

class FurnitureTest {
    private fun lines(vararg sans: String, startPly: Int = 0) =
        moveRows(RcMoveItem.list(sans.toList(), startPly)).map { "${it.number}. ${it.white?.san ?: "-"} ${it.black?.san ?: "-"}" }

    @Test
    fun twoMovesInALine() {
        assertEquals(listOf("1. e4 e5", "2. Nf3 -"), lines("e4", "e5", "Nf3"))
        assertEquals(emptyList(), lines())
    }

    @Test
    fun aGameThatStartsWithBlackBeginsWithHalfALine() {
        assertEquals(listOf("9. - b5", "10. Nxb5 cxb5"), lines("b5", "Nxb5", "cxb5", startPly = 17))
    }

    @Test
    fun aMoveKnowsItsNumberAndHowItIsSpoken() {
        val moves = RcMoveItem.list(listOf("b5", "Nxb5"), startPly = 17, grades = listOf(null, RcMoveGrade.Brilliant))
        assertEquals(listOf("9…b5", "10.Nxb5"), moves.map { it.text })
        assertEquals(listOf(Side.BLACK, Side.WHITE), moves.map { it.side })
        assertEquals(listOf("9. Black, b5", "10. White, Nxb5, Brilliant"), moves.map { it.spoken })
    }

    @Test
    fun aRunningClockWakesUpWhenItsTextChanges() {
        for (left in listOf(3_599_999L, 201_500L, 201_000L, 60_001L, 10_000L, 9_999L, 9_600L, 1_234L, 100L, 1L)) {
            val wait = untilNextText(left)
            assertNotEquals(ClockText.clock(left), ClockText.clock(left - wait), "after $wait of $left")
            if (wait in 2..left) assertEquals(ClockText.clock(left), ClockText.clock(left - wait + 1), "before $wait of $left")
        }
    }

    @Test
    fun aClockIsReadInWords() {
        assertEquals("3 minutes 21 seconds", spokenTime(201_900))
        assertEquals("1 hour 1 minute 1 second", spokenTime(3_661_000))
        assertEquals("2 hours", spokenTime(7_200_000))
        assertEquals("0 seconds", spokenTime(-5))
    }

    @Test
    fun theAlarmRingsOnceUntilTheClockWasAtElevenSeconds() {
        val alarm = LowTimeAlarm()
        assertEquals(false, alarm.rings(10_000, true))
        assertEquals(false, alarm.rings(9_999, false), "not while the other side is to move")
        assertEquals(true, alarm.rings(9_999, true))
        assertEquals(false, alarm.rings(5_000, true))
        assertEquals(false, alarm.rings(10_900, true))
        assertEquals(false, alarm.rings(9_000, true), "an increment of 2 seconds does not ring again")
        assertEquals(false, alarm.rings(11_000, true))
        assertEquals(true, alarm.rings(9_900, true))
        assertEquals(false, LowTimeAlarm().rings(0, true))
    }

    @Test
    fun movesAreReadAsPeopleTypeThem() {
        val start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        assertEquals(listOf("g1f3", "g1f3", "e2e4", "e2e4", "e2e4"), listOf("Nf3", " nf3 ", "e4", "e2e4", "e2-e4").map { moveOf(it, start)?.toString() })
        assertNull(moveOf("Nf6", start))
        assertNull(moveOf("", start))
        assertNull(moveOf("e4", "not a position"))
        assertEquals("e1g1", moveOf("0-0", "4k3/8/8/8/8/8/8/4K2R w K - 0 1")?.toString())
        val pawn = "8/4P1k1/8/8/8/8/8/4K3 w - - 0 1"
        assertEquals(listOf("e7e8q", "e7e8n", "e7e8q"), listOf("e8=Q", "e8=N", "e7e8q").map { moveOf(it, pawn)?.toString() })
    }

    @Test
    fun aPawnOfTheBFileIsNotABishop() {
        val fen = "4k3/8/8/2p5/1P6/8/8/4K3 w - - 0 1"
        assertEquals("b4c5", moveOf("bxc5", fen)?.toString())
        assertEquals("b4b5", moveOf("b5", fen)?.toString())
    }
}
