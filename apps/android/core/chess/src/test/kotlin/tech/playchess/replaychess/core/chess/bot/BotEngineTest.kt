package tech.playchess.replaychess.core.chess.bot

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.array
import tech.playchess.replaychess.core.chess.boolean
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.long
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.strings
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** `packages/game-core/test/strength.test.ts` and the vectors `prng`, `botPicks` and `allowsMateInOne`. */
class BotEngineTest {
    private fun line(uci: String, centipawns: Int = 0, mate: Int? = null) = EngineLine(uci, mate, centipawns, 1)

    @Test
    fun `the seed and the random numbers`() {
        for (case in Fixtures.vectors.objects("prng")) {
            val hash = BotEngine.hash(case.string("ref"))
            assertEquals(case.long("hash"), hash.toUInt().toLong())
            assertEquals(case.long("seed"), (hash + case.int("ply")).toUInt().toLong())
            val random = Mulberry32(hash + case.int("ply"))
            assertEquals(case.array("first").map { it.jsonPrimitive.double }, List(4) { random.next() }, case.string("ref"))
        }
    }

    @Test
    fun `the web's choices from the same lines`() {
        val cases = Fixtures.vectors.objects("botPicks")
        for (case in cases) {
            val lines = case.objects("lines").map { it.toLine() }
            val picks = List(20) {
                BotEngine.chooseMove(case.string("ref"), it, case.string("fen"), webWeakening(case.int("elo")), lines)
            }
            assertEquals(case.strings("picksForPly0to19"), picks, "${case.string("ref")} ${case.int("elo")}")
        }
        assertEquals(11, cases.size)
    }

    private fun JsonObject.toLine() =
        line(string("uci"), if ("cp" in this) int("cp") else 0, if ("mate" in this) int("mate") else null)

    /** The weak rungs of the web's ladder, which the vectors were made with. */
    private fun webWeakening(elo: Int): Weakening = when (elo) {
        400 -> Weakening(0.6, 300, 0.41)
        600 -> Weakening(0.6, 250, 0.31)
        800 -> Weakening(0.6, 200, 0.21)
        1_000 -> Weakening(0.6, 150, 0.2)
        1_200 -> Weakening(0.6, 120, 0.14)
        else -> error("no weak rung $elo")
    }

    @Test
    fun `moves that allow mate in one`() {
        for (case in Fixtures.vectors.objects("allowsMateInOne")) {
            val expected = case.boolean("allowsMateInOne")
            assertEquals(expected, BotEngine.allowsMateInOne(case.string("fen"), case.string("uci")), case.string("uci"))
        }
        assertTrue(BotEngine.allowsMateInOne(INITIAL_FEN, "e2e5"), "a move that is not legal is never safe")
    }

    @Test
    fun `a weak bot never allows mate in one by its own choice`() {
        val danger = "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2"
        val picks = List(300) { BotEngine.chooseMove("y", it, danger, webWeakening(400), listOf(line("e2e4"))) }
        assertNotEquals(1, picks.toSet().size)
        assertFalse("g2g4" in picks)
    }

    @Test
    fun `alternatives stay under the limit of loss`() {
        val lines = listOf(line("e2e4", 30), line("d2d4", 25), line("g1f3", 20), line("f2f3", -400))
        val onlyLines = Weakening(altPct = 1.0, maxLossCp = 300, randomPct = 0.0)
        val picks = List(200) { BotEngine.chooseMove("x", it, INITIAL_FEN, onlyLines, lines) }.toSet()
        assertEquals(setOf("d2d4", "g1f3"), picks)
    }

    @Test
    fun `the best move without weakening, with a mate and without lines`() {
        val lines = listOf(line("e2e4", 30), line("d2d4", 25))
        assertEquals("e2e4", BotEngine.chooseMove("cref", 0, INITIAL_FEN, null, lines))
        val mate = listOf(line("e2e4", mate = 3), line("d2d4", 25))
        assertTrue(List(50) { BotEngine.chooseMove("cref", it, INITIAL_FEN, webWeakening(400), mate) }.all { it == "e2e4" })
        assertEquals("a2a3", BotEngine.chooseMove("cref", 0, INITIAL_FEN, null, emptyList()))
        assertEquals("", BotEngine.chooseMove("cref", 0, "k7/2K5/2N5/8/8/8/8/8 b - - 0 1", null, emptyList()))
        assertEquals(listOf(99_997, -99_997, 12), listOf(line("a", mate = 3), line("a", mate = -3), line("a", 12)).map(BotEngine::score))
    }

    @Test
    fun `the ladder of the app's engine`() {
        val ladder = Ladder.native
        assertEquals((400..2_200 step 200).toList(), ladder.rows.map { it.elo })
        assertTrue(ladder.engine.startsWith("chal-"))
        assertEquals(1_200, ladder.rung(1_300).elo, "a tie goes down")
        assertEquals(400, ladder.rung(1).elo)
        assertEquals(2_200, ladder.rung(3_000).elo)
        for (rung in ladder.rows) {
            assertTrue(rung.nodes > 0 && rung.multiPv in 1..4, "$rung")
            rung.weaken?.let { assertTrue(it.altPct + it.randomPct <= 1.0 && it.maxLossCp > 0, "$rung") }
        }
        assertEquals(ladder.rows.map { it.nodes }.sorted(), ladder.rows.map { it.nodes }, "stronger rungs never search less")
    }

    @Test
    fun `the strength to offer`() {
        val offers = listOf(1_184 to 1_200, 1_150 to 1_200, 1_149 to 1_100, 150 to 400, 2_900 to 2_200)
        for ((rating, elo) in offers) assertEquals(elo, Ladder.defaultElo(rating), "$rating")
        assertEquals(1_200, Ladder.defaultElo(null as Int?))
    }

    @Test
    fun `hints name the piece and then the move`() {
        assertEquals("Hint 1 of 2: look at your knight.", Hints.view(1, INITIAL_FEN, "g1f3")?.text)
        assertEquals("Hint 1 of 2: look at your pawn on e2.", Hints.view(1, INITIAL_FEN, "e2e4")?.text)
        val second = Hints.view(2, INITIAL_FEN, "g1f3")
        assertEquals("Hint 2 of 2: play Nf3.", second?.text)
        assertEquals("g1" to "f3", second?.arrow?.let { it.from.name to it.to.name })
        val castling = "r3kbnr/pppqpppp/2n5/3p1b2/3P1B2/2N5/PPPQPPPP/R3KBNR w KQkq - 6 5"
        assertEquals("Hint 2 of 2: castle long, O-O-O.", Hints.view(2, castling, "e1c1")?.text)
        assertNull(Hints.view(2, INITIAL_FEN, "e2e5"))
        assertNull(Hints.view(1, INITIAL_FEN, "e4e5"))

        assertEquals(1, Hints.nextLevel(null, INITIAL_FEN))
        val first = HintProgress("", 0).shown(INITIAL_FEN, 1)
        assertEquals(2, Hints.nextLevel(first, INITIAL_FEN))
        val both = first.shown(INITIAL_FEN, 2)
        assertNull(Hints.nextLevel(both, INITIAL_FEN))
        assertNull(Hints.nextLevel(both.shown(INITIAL_FEN, 1), INITIAL_FEN), "a level is never taken back")
        assertEquals(1, Hints.nextLevel(both, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"))
    }

    @Test
    fun `the hint cache knows positions, not counters`() {
        val cache = HintCache()
        cache[INITIAL_FEN] = "e2e4"
        assertEquals("e2e4", cache[INITIAL_FEN.replace("0 1", "4 9")])
        repeat(70) { cache["$it w - - 0 1"] = "a2a3" }
        assertNull(cache[INITIAL_FEN], "it is emptied when it is full")
    }

    @Test
    fun `draw offers and think times`() {
        assertTrue(BotManners.acceptsDraw(60, 29))
        assertFalse(BotManners.acceptsDraw(59, 0))
        assertFalse(BotManners.acceptsDraw(80, -30))
        assertFalse(BotManners.acceptsDraw(80, null))
        assertFalse(BotManners.canOfferDraw(1))
        assertEquals(1_500, BotManners.drawAnswerDelayMillis(0.0))
        assertEquals(2_499, BotManners.drawAnswerDelayMillis(0.999))
        assertEquals(450, BotManners.thinkDelayMillis(0.0, 20, 600_000))
        assertEquals(1_000, BotManners.thinkDelayMillis(1.0, 40, 600_000))
        assertEquals(400, BotManners.thinkDelayMillis(1.0, 40, 20_000))
        assertEquals(100, BotManners.thinkDelayMillis(0.5, 40, 5_000))
        assertEquals(650, BotManners.thinkDelayMillis(0.5, 40, null))
    }
}
