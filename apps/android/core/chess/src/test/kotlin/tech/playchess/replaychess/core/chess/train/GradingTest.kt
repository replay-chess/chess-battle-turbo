package tech.playchess.replaychess.core.chess.train

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `packages/chess-training/src/{grade,mates}.test.ts`. */
class GradingTest {
    private class Row(val flags: SolveFlags, val suggested: TrainGrade, val note: String, val score: Double, val streak: Int)

    @Test
    fun `the table of suggested grades`() {
        val shown = "You saw the solution, so Again is suggested: it comes back in under 10 minutes."
        val rows = listOf(
            Row(SolveFlags(), TrainGrade.GOOD, "Solved first time. Pick Easy if it felt instant.", 1.0, 6),
            Row(SolveFlags(hints = 1), TrainGrade.HARD, "Solved with a hint, so Hard is suggested.", 0.5, 5),
            Row(SolveFlags(hints = 2), TrainGrade.HARD, "Solved with a hint, so Hard is suggested.", 0.5, 5),
            Row(SolveFlags(wrongs = 1), TrainGrade.AGAIN, "One wrong try, so Again is suggested.", 0.0, 0),
            Row(SolveFlags(shown = true, wrongs = 1), TrainGrade.AGAIN, shown, 0.0, 0),
            Row(SolveFlags(shown = true), TrainGrade.AGAIN, shown, 0.0, 0),
            Row(SolveFlags(acceptedNonBest = true), TrainGrade.GOOD, "Good enough. The engine's best was Qc1.", 1.0, 6),
            Row(SolveFlags(wrongs = 3, hints = 1), TrainGrade.AGAIN, "3 wrong tries, so Again is suggested.", 0.0, 0),
        )
        for (row in rows) {
            assertEquals(row.suggested, row.flags.suggested, "${row.flags}")
            assertEquals(row.note, row.flags.note("Qc1"))
            assertEquals(row.score, row.flags.score)
            assertEquals(row.score == 1.0, row.flags.isFirstTry)
            assertEquals(row.streak, row.flags.streakAfter(5))
            assertEquals(row.streak == 0, row.flags.isStreakReset)
        }
    }

    @Test
    fun `grades and their wire names`() {
        assertEquals(TrainGrade.entries, TrainGrade.entries.map { TrainGrade.ofWire(it.wire) })
        assertNull(TrainGrade.ofWire("GOOD"))
    }

    private data class Item(val id: String, val pass: Int, val label: String)

    private fun items(count: Int) = List(count) { Item("i${it + 1}", 1, "item ${it + 1}") }

    private fun again(items: List<Item>, index: Int) =
        Requeue.afterAgain(items, index, Item::id, { it.pass == 2 }) { item, id -> Item(id, 2, "${item.label} again") }

    @Test
    fun `Again puts the copy three items later or at the end`() {
        assertEquals(listOf(4, 9, 10, 10), listOf(0, 5, 7, 9).map { Requeue.indexAfter(it, 10) })
        val ten = again(items(10), 0)
        assertEquals("i1 i2 i3 i4 i1b i5 i6 i7 i8 i9 i10", ten.joinToString(" ") { it.id })
        assertEquals(Item("i1b", 2, "item 1 again"), ten[4])
        assertEquals("i1 i2 i3 i3b", again(items(3), 2).joinToString(" ") { it.id })
    }

    @Test
    fun `a copy comes once and never from a copy`() {
        val once = again(items(6), 1)
        assertSame(once, again(once, once.indexOfFirst { it.id == "i2b" }))
        assertSame(once, again(once, 1))
    }

    @Test
    fun `a full session takes no copy`() {
        val full = items(Requeue.MAX_ITEMS)
        assertSame(full, again(full, 30))
        assertEquals(Requeue.MAX_ITEMS, again(items(Requeue.MAX_ITEMS - 1), 30).size)
        val two = items(2)
        assertSame(two, again(two, 5))
    }

    private val rooks = "6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1"

    @Test
    fun `every mate in one`() {
        assertEquals(listOf("a1a8", "b1b8", "c1c8", "d1d8"), Mates.matingMoves("6k1/5ppp/8/8/8/8/5PPP/RRRQ2K1 w - - 0 1").sorted())
        assertEquals(listOf("c7c8q", "c7c8r"), Mates.matingMoves("k7/2P5/1K6/8/8/8/8/8 w - - 0 1").sorted())
        assertEquals(emptyList(), Mates.matingMoves("garbage"))
    }

    @Test
    fun `another mate is as good as the one of the solution`() {
        assertTrue(Mates.givesMate(rooks, "a1a8"))
        assertTrue(Mates.isAlternative(rooks, "a1a8", "b1b8"))
        assertFalse(Mates.isAlternative(rooks, "a1a8", "a1a8"))
        assertFalse(Mates.isAlternative(rooks, "a1a8", "a1a7"))
        assertFalse(Mates.isAlternative(rooks, "a1a2", "b1b8"))
        assertFalse(Mates.givesMate("not a fen", "a1a8"))
        assertFalse(Mates.givesMate(rooks, "e2e4"))
        assertFalse(Mates.givesMate("k7/2P5/1K6/8/8/8/8/8 w - - 0 1", "c7c8"), "a promotion must name its piece")
    }
}
