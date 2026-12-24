package tech.playchess.replaychess.core.chess.rules

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.chess.Golden
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.intOrNull
import tech.playchess.replaychess.core.chess.practice.CoachHint
import tech.playchess.replaychess.core.chess.review.MoveGrade
import tech.playchess.replaychess.core.chess.review.MoveReason
import tech.playchess.replaychess.core.chess.review.StoredEval
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.strings
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** `packages/chess-analysis/src/{see,coach/hint}.test.ts`, and the web's answers for positions of the puzzles. */
class TacticsTest {
    private val golden = Golden.json("hints.json").jsonArray.map { it.jsonObject }

    @Test
    fun `hints, exchanges and reasons are the web's`() {
        assertTrue(golden.size > 40, "${golden.size}")
        for (case in golden) {
            val fen = case.string("fen")
            val best = case.string("best")
            val hints = case.strings("hints").map { text -> text.takeUnless { it.startsWith("illegal_") } }
            assertEquals(hints, listOf(1, 2).map { CoachHint.text(fen, best, it) }, "$fen $best")
            assertEquals(case.intOrNull("gain"), Tactics.exchangeGain(fen, best), "$fen $best")
            val eval = StoredEval(case.int("evalBefore"))
            val reasons = listOf(MoveGrade.GREAT, MoveGrade.EXCELLENT, MoveGrade.MISS).map { MoveReason.of(it, fen, best, eval, Fen.sideToMove(fen)) }
            assertEquals(case.strings("reasons"), reasons, "$fen $best $eval")
        }
    }

    @Test
    fun `the coach names what the move does`() {
        val game = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19"
        val cases = listOf(
            Triple(game, "f1f5", "Rxf5 wins the loose bishop on f5."),
            Triple("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "d1d8", "Rd8# is mate."),
            Triple("r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7", "Nc7+ forks the king and the rook."),
            Triple("4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5 wins material."),
            Triple("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8+ gives check."),
            Triple("4k3/4n3/8/8/8/8/8/R5K1 w - - 0 1", "a1e1", "Re1 pins the knight on e7."),
            Triple("8/P5k1/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q promotes to a queen."),
            Triple(INITIAL_FEN, "e2e4", "e4 is the engine’s move here."),
        )
        cases.forEach { (fen, move, text) -> assertEquals(text, CoachHint.text(fen, move, 2)) }
        assertEquals("Look at your rook on f1.", CoachHint.text(game, "f1f5", 1))
        assertNull(CoachHint.text("not a fen", "f1f5", 1))
        assertNull(CoachHint.text(game, "f1f7", 1))
        assertNull(CoachHint.text(game, "d8d1", 2))
        assertEquals(CoachHint.cacheKey(INITIAL_FEN, "g1f3", 1), CoachHint.cacheKey(INITIAL_FEN.replace("0 1", "3 9"), "g1f3", 1))
    }

    @Test
    fun exchanges() {
        fun on(fen: String, square: String) = Tactics.exchange(Chess(fen), Square.of(square))
        // A defended pawn is not worth a rook; without its defender it is.
        assertEquals(0, on("4k3/8/2p5/3p4/8/8/8/3RK3 w - - 0 1", "d5"))
        assertEquals(1, on("4k3/8/8/3p4/8/8/8/3RK3 w - - 0 1", "d5"))
        // The rook behind the rook takes back.
        assertEquals(1, on("3rk3/8/8/3p4/8/8/3R4/3RK3 w - - 0 1", "d5"))
        // The knight is pinned to its king and does not guard.
        assertEquals(1, on("4k3/8/2n5/4p3/B7/5N2/8/4K3 w - - 0 1", "e5"))
        assertEquals(8, Tactics.exchangeGain("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q"))
        assertNull(Tactics.exchangeGain("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8"))
    }

    @Test
    fun `pins and loose pieces`() {
        val pinned = Chess("4k3/8/2n5/8/B7/8/8/4K3 b - - 0 1")
        assertEquals(listOf(Tactics.Pin(Square.of("a4"), Square.of("c6"), Square.of("e8"), isAbsolute = true)), Tactics.pins(pinned))
        val toQueen = Chess("3qk3/4p3/5n2/6B1/8/8/8/4K3 w - - 0 1")
        assertTrue(Tactics.pins(toQueen).isEmpty(), "the pawn is between")
        val relative = Tactics.pins(Chess("3qk3/8/5n2/6B1/8/8/8/4K3 w - - 0 1")).single()
        assertEquals("g5 f6 d8", "${relative.pinner} ${relative.pinned} ${relative.behind}")
        assertFalse(relative.isAbsolute)
        assertTrue(Tactics.isUndefended(pinned, Square.of("a4")))
        assertFalse(Tactics.isUndefended(pinned, Square.of("e8")))
    }
}
