package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Side
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `packages/chess-analysis/src/{codec,winpct}.test.ts`, the parts that a client needs. */
class ReviewCodecTest {
    // Grades

    @Test
    fun `codes, letters and keys of the grades`() {
        val keys = "brilliant great best excellent good book forced interesting inaccuracy mistake miss blunder".split(' ')
        assertEquals(keys, MoveGrade.entries.map { it.key })
        assertEquals("BGbEgkFNIMSX", MoveGrade.entries.joinToString("") { it.letter.toString() })
        assertEquals((1..12).toList(), MoveGrade.entries.map { it.code })
        MoveGrade.entries.forEach { grade ->
            assertEquals(listOf(grade, grade, grade), listOf(MoveGrade.ofCode(grade.code), MoveGrade.ofKey(grade.key), MoveGrade.ofLetter(grade.letter)))
        }
        assertEquals("Inaccuracy", MoveGrade.INACCURACY.label)
        assertNull(MoveGrade.ofCode(0))
        assertNull(MoveGrade.ofCode(13))
        assertEquals(listOf(MoveGrade.BEST, null, null), MoveGrade.decode("b.Z"), "a letter of a later version is no grade")
        val random = Random(7)
        repeat(1_000) {
            val grades = List(random.nextInt(12)) { MoveGrade.ofCode(random.nextInt(13)) }
            assertEquals(grades, MoveGrade.decode(MoveGrade.encode(grades)))
        }
    }

    // Moves

    @Test
    fun `the number of a move`() {
        assertEquals(12 + 64 * 28, MoveCode.encode("e2e4"))
        assertEquals(48 + 64 * 56 + 4096 * 4, MoveCode.encode("a7a8q"))
        assertEquals(48 + 64 * 56 + 4096, MoveCode.encode("a7a8n"))
        assertNull(MoveCode.decode(0))
        listOf("e2e2", "e2e4k", "").forEach { assertFailsWith<IllegalArgumentException>(it) { MoveCode.encode(it) } }
        listOf(64 * 5 + 5, 63 + 64 * 63 + 4096 * 4 + 1, -1).forEach { assertFailsWith<IllegalArgumentException> { MoveCode.decode(it) } }
        for (piece in "nbrq") for (uci in listOf("a7a8", "h2h1", "b7a8", "g2h1")) {
            assertEquals("$uci$piece", MoveCode.decode(MoveCode.encode("$uci$piece")))
        }
        val random = Random(42)
        var chess = Chess()
        repeat(10_000) {
            val moves = chess.legalUciMoves()
            if (moves.isEmpty() || chess.ply > 120) {
                chess = Chess()
            } else {
                val move = moves.random(random)
                assertEquals(move.uci, MoveCode.decode(MoveCode.encode(move.uci)))
                chess.play(move)
            }
        }
    }

    @Test
    fun `the best moves in words`() {
        assertEquals(listOf("e2e4", null, "a7a8q"), MoveCode.decodeWords("e2e4 - a7a8q"))
        assertEquals(emptyList(), MoveCode.decodeWords(""))
        assertEquals(listOf("e2e4", null), MoveCode.decodeWords("e2e4 what"))
    }

    // Evaluations

    @Test
    fun `stored evaluations`() {
        assertEquals(9_999, StoredEval.centipawns(12_345).code)
        assertEquals(-9_999, StoredEval.centipawns(-12_345).code)
        assertNull(StoredEval(-35).mateIn)
        for (moves in listOf(0, 1, 12, StoredEval.MAX_MATE)) {
            assertEquals(30_000 - moves, StoredEval.mate(Side.WHITE, moves).code)
            assertEquals(moves - 30_000, StoredEval.mate(Side.BLACK, moves).code)
            assertEquals(moves, StoredEval.mate(Side.BLACK, moves).mateIn)
            assertTrue(StoredEval.mate(Side.BLACK, moves).isValid)
        }
        assertFailsWith<IllegalArgumentException> { StoredEval.mate(Side.WHITE, StoredEval.MAX_MATE + 1) }
        assertFalse(StoredEval(StoredEval.NO_SECOND).isValid)
        assertNull(StoredEval(StoredEval.NO_SECOND).mateIn)
        assertFalse(StoredEval(15_000).isValid)
        assertEquals(-120, StoredEval(120).from(Side.BLACK).code)
        assertEquals(3, StoredEval(-29_997).from(Side.BLACK).mateIn)
    }

    @Test
    fun `an engine's answer from White's side`() {
        assertEquals(-35, StoredEval.ofEngine(-35, null, Side.WHITE).code)
        assertEquals(35, StoredEval.ofEngine(-35, null, Side.BLACK).code)
        val mates = listOf(3 to Side.WHITE, 3 to Side.BLACK, -2 to Side.WHITE, -1 to Side.BLACK, 0 to Side.BLACK)
        assertEquals(listOf(29_997, -29_997, -29_998, 29_999, 30_000), mates.map { (n, side) -> StoredEval.ofEngine(0, n, side).code })
    }

    @Test
    fun `chances to win`() {
        fun near(expected: Double, code: Int) = assertTrue(abs(expected - StoredEval(code).winPercent) <= 0.01, "$code")
        mapOf(0 to 50.0, 100 to 59.1, 300 to 75.11, 1_000 to 97.54, -1_000 to 2.46, -100 to 40.9).forEach { (code, win) -> near(win, code) }
        listOf(9_999, 29_999, 30_000, 29_988).forEach { assertEquals(StoredEval(1_000).winPercent, StoredEval(it).winPercent) }
        assertEquals(StoredEval(-1_000).winPercent, StoredEval(-29_988).winPercent)
        for (code in listOf(0, 35, 100, 437, 1_000)) {
            assertTrue(abs(StoredEval(code).winPercent + StoredEval(-code).winPercent - 100) < 1e-9)
        }
    }

    @Test
    fun `words and scores`() {
        val words = mapOf(
            30 to "About level", 120 to "White is better", -400 to "Black is winning", -100 to "Black is better",
            30_000 to "Checkmate", -30_000 to "Checkmate", 29_997 to "White is winning",
        )
        words.forEach { (code, text) -> assertEquals(text, StoredEval(code).words) }
        assertEquals("+0.4 −0.4", "${StoredEval(36).score(Side.WHITE)} ${StoredEval(36).score(Side.BLACK)}")
        assertEquals("M3 −M3", "${StoredEval(29_997).score(Side.WHITE)} ${StoredEval(29_997).score(Side.BLACK)}")
        assertEquals("+0.0", StoredEval(0).score(Side.BLACK))
        assertTrue(StoredEval(1_000).barPercent > 90 && StoredEval(-1_000).barPercent < 10)
    }

    // News from the socket

    private val known = GradedPlies(graded = 2, total = 6, evals = listOf(15, 30, 25), best = "e2e4 e7e5", grades = "kk")
    private val delta = GradeDelta(from = 2, graded = 4, total = 6, evals = listOf(25, 40, -10), best = "g1f3 b8c6", grades = "bX")

    @Test
    fun `new grades are put in their place`() {
        assertEquals(GradedPlies(4, 6, listOf(15, 30, 25, 40, -10), "e2e4 e7e5 g1f3 b8c6", "kkbX"), known.with(delta))
        val padded = known.copy(best = "e2e4 e7e5 - - - -", grades = "kk....")
        val again = delta.copy(from = 1, evals = listOf(30, 26, 40, -10), best = "e7e5 g1f3 b8c6", grades = "kbX")
        assertEquals(GradedPlies(4, 6, listOf(15, 30, 26, 40, -10), "e2e4 e7e5 g1f3 b8c6 - -", "kkbX.."), padded.with(again))
        val empty = GradedPlies(0, 0, emptyList(), "", "")
        assertEquals(GradedPlies(4, 6, listOf(1, 2, 3, 4, 5), "e2e4 - g1f3 b8c6", "k.bX"), empty.with(GradeDelta(0, 4, 6, listOf(1, 2, 3, 4, 5), "e2e4 - g1f3 b8c6", "k.bX")))
    }

    @Test
    fun `news that does not fit`() {
        assertEquals(DeltaFit.APPLY, delta.fit(known))
        assertEquals(DeltaFit.STALE, delta.copy(graded = 2).fit(known))
        assertSame(known, known.with(delta.copy(graded = 1)))
        assertEquals(DeltaFit.GAP, delta.copy(from = 3).fit(known))
        assertEquals(DeltaFit.GAP, delta.copy(from = -1).fit(known))
        assertSame(known, known.with(delta.copy(from = 3)))
        assertEquals(DeltaFit.CLOSED, delta.fit(known, isFinal = true))
        assertEquals(DeltaFit.CLOSED, delta.fit(null))
    }
}
