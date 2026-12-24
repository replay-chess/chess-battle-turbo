package tech.playchess.replaychess.core.chess.train

import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.boolean
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.strings
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `packages/chess-training/src/opening/{line,accept,user-color,drill}.test.ts` and `LineDrill.test.ts`. */
class DrillTest {
    private val fixture = Fixtures.fixture("learn/italian-drill.json").jsonObject
    private val notes = Fixtures.json("apps/web/content/openings/notes/italian-game.json").jsonObject
    private val pairs = Fixtures.fixture("learn/transpositions.json").jsonObject.objects("pairs")
    private val intro = "Open Games & French Defense: intro."
    private val italian = OpeningLine.build("Italian Game", pgn("C50", "Italian Game"), notes.string("drillLine"), notes.strings("notes"), intro)

    private fun pgn(eco: String, name: String): String = Fixtures.openings.first { it.first == eco && it.second == name }.third

    private fun ucis(line: String) = OpeningLine.replayUcis(line.split(' '))

    private fun fails(error: OpeningLine.Error, block: () -> Unit) =
        assertEquals(error, assertFailsWith<OpeningLine.LineException> { block() }.error)

    // The line of an opening

    @Test
    fun `the moves of a PGN`() {
        assertEquals("e4 e5 Nf3 Nc6 Bc4", OpeningLine.sansOf("1. e4 e5 2. Nf3 Nc6 3. Bc4").joinToString(" "))
        assertEquals("e4 c5 Nf3", OpeningLine.sansOf("1.e4 c5 2.Nf3").joinToString(" "))
        val full = "[Event \"x\"]\n[Site \"y\"]\n\n1. e4 {best by test} e5 (1... c5 2. Nf3 (2. c3)) 2. Nf3!? $1 2... Nc6 ; rest\n3. Bc4 1-0"
        assertEquals("e4 e5 Nf3 Nc6 Bc4", OpeningLine.sansOf(full).joinToString(" "))
        assertEquals("Nf6 O-O-O", OpeningLine.sansOf("12...Nf6 13.O-O-O *").joinToString(" "))
    }

    @Test
    fun `SAN and UCI give the same steps`() {
        val byUci = ucis(fixture.string("drillLine"))
        assertEquals(fixture.int("plies"), byUci.size)
        assertEquals(fixture.string("finalFen"), byUci.last().fen)
        assertEquals(byUci, OpeningLine.replaySans(byUci.map { it.san }))
        assertEquals("a7a8n", OpeningLine.replayUcis(listOf("a7a8n"), "8/P6k/8/8/8/8/8/K7 w - - 0 1").single().uci)
        assertEquals("a7a8q", OpeningLine.replaySans(listOf("a8=Q"), "8/P6k/8/8/8/8/8/K7 w - - 0 1").single().uci)
        fails(OpeningLine.Error.ILLEGAL_MOVE) { OpeningLine.replaySans(listOf("e4", "e5", "Ke3")) }
        fails(OpeningLine.Error.ILLEGAL_MOVE) { ucis("e2e4 e7e9") }
        fails(OpeningLine.Error.ILLEGAL_MOVE) { ucis("e2e4 e2e4") }
    }

    @Test
    fun `the Italian Game with its drill`() {
        assertEquals(10, italian.steps.size)
        assertEquals(fixture.string("finalFen"), italian.steps.last().fen)
        assertEquals(Side.WHITE, italian.side)
        assertTrue(italian.isDrillable)
        assertEquals(fixture.int("userMoves"), italian.steps.indices.count(italian::isPlayersPly))
        assertEquals(notes.string("drillLine"), fixture.string("drillLine"))

        assertEquals(intro, italian.ideaAfter(0))
        assertEquals("1.e4 takes the centre and opens lines for the queen and bishop.", italian.ideaAfter(1))
        assertEquals("5…exd4 takes. Now 6.cxd4 gives White a big centre.", italian.ideaAfter(10))
        val bare = OpeningLine.build("Italian Game", pgn("C50", "Italian Game"), fixture.string("drillLine"), listOf("Centre.", null, ""))
        assertEquals(listOf("Centre.") + List(4) { "Book move." } + List(5) { "" }, (1..10).map(bare::ideaAfter))
    }

    @Test
    fun `a drill goes on from its opening`() {
        fails(OpeningLine.Error.NOT_AN_EXTENSION) {
            OpeningLine.build("Italian Game", fixture.string("pgn"), "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6")
        }
        fails(OpeningLine.Error.NOT_AN_EXTENSION) { OpeningLine.build("Italian Game", fixture.string("pgn"), "e2e4 e7e5 g1f3 b8c6") }
        fails(OpeningLine.Error.EMPTY) { OpeningLine.build("Nothing", "") }
        assertEquals(5, OpeningLine.build("Italian Game", fixture.string("pgn"), "  ").steps.size)

        val sicilian = OpeningLine.build("Sicilian Defense", "1. e4 c5", "e2e4 c7c5 g1f3 d7d6")
        assertEquals(Side.BLACK, sicilian.side, "the side of the opening, not of the drill")
        assertTrue(sicilian.isDrillable)
        assertFalse(OpeningLine.build("Sicilian Defense", "1. e4 c5").isDrillable)
    }

    @Test
    fun `every opening of the catalogue`() {
        assertTrue(Fixtures.openings.size > 3_000)
        for ((eco, name, pgn) in Fixtures.openings) {
            val line = OpeningLine.build(name, pgn)
            assertEquals(OpeningLine.sansOf(pgn), line.steps.map { it.san }, "$eco $name")
            assertEquals(if (line.steps.size % 2 == 1) Side.WHITE else Side.BLACK, line.side)
            assertEquals(line.steps.size >= 4, line.isDrillable)
        }
        assertEquals(Side.WHITE, OpeningLine.build("Queen's Gambit", pgn("D06", "Queen's Gambit")).side)
        assertEquals(Side.BLACK, OpeningLine.build("Sicilian Defense", pgn("B20", "Sicilian Defense")).side)
    }

    @Test
    fun `short names and move text`() {
        val names = mapOf(
            "Italian Game" to "Italian",
            "Sicilian Defense: Najdorf Variation, English Attack" to "Sicilian",
            "Ruy Lopez" to "Ruy Lopez",
            "Queen's Gambit Declined" to "Queen's Gambit Declined",
            "English Opening" to "English",
        )
        for ((name, short) in names) assertEquals(short, italian.copy(name = name).shortName)
        assertEquals("1.e4 e5 2.Nf3 Nc6 3.Bc4", OpeningLine.format(listOf("e4", "e5", "Nf3", "Nc6", "Bc4")))
    }

    // Judging a move

    private fun verdict(fen: String, uci: String, expected: OpeningLine.Step) =
        DrillVerdict.of(assertNotNull(PlayedMove.of(fen, uci)), expected)

    @Test
    fun `a move is right by itself or by the position it reaches`() {
        val line = italian.steps
        assertEquals(DrillVerdict.EXACT, verdict(line[3].fen, "f1c4", line[4]))
        assertEquals(DrillVerdict.WRONG, verdict(line[3].fen, "f1b5", line[4]))
        val otherOrder = ucis("g1f3 b8c6 e2e4").last().fen
        assertEquals(DrillVerdict.TRANSPOSITION, verdict(otherOrder, "e7e5", line[3]))
        assertEquals(DrillVerdict.WRONG, verdict(otherOrder, "e7e6", line[3]))
        val pawn = "8/P6k/8/8/8/8/8/K7 w - - 0 1"
        val queen = OpeningLine.replayUcis(listOf("a7a8q"), pawn).single()
        assertEquals(DrillVerdict.EXACT, verdict(pawn, "A7A8Q", queen))
        assertEquals(DrillVerdict.WRONG, verdict(pawn, "a7a8n", queen))
    }

    @Test
    fun `the pairs of the fixture transpose as they say`() {
        assertEquals(3, pairs.size)
        for (pair in pairs) {
            fun epd(side: String) = Fen.epdOf(ucis(pair.strings(side).joinToString(" ")).last().fen)
            assertEquals(pair.boolean("sameEpd"), epd("a") == epd("b"))
        }
    }

    // The drill

    private fun DrillRun.next(uci: String, now: Long = 0): DrillRun = play(uci, now)

    @Test
    fun `a clean run`() {
        var run = DrillRun.start(italian, now = 1_000)
        var now = 1_000L
        assertEquals("0 of 5 White moves", run.progress)
        while (!run.isComplete) {
            now += 500
            run = if (run.isPlayersTurn) {
                assertNull(run.timer)
                run.play(italian.steps[run.ply].uci, now)
            } else {
                assertEquals(400L, run.timer)
                assertNull(run.mover)
                run.tick(now)
            }
        }
        assertEquals(fixture.string("finalFen"), run.fen)
        assertEquals(DrillScore(0, 0, 5_000), run.score)
        assertEquals("5 of 5 White moves", run.progress)
        assertNull(run.timer)
        assertNull(run.mover)
    }

    @Test
    fun `a wrong move goes back and its reason stays`() {
        val before = DrillRun.start(italian, 0).next("e2e4").tick(2)
        var run = before.next("b1c3")
        val notice = "Nc3 is a fine move, but it isn't the Italian. 2.Nf3 develops with tempo: it attacks e5."
        assertEquals(1, run.mistakes)
        assertEquals(before.ply, run.ply)
        assertEquals("b1c3", run.wrong?.uci)
        assertEquals(notice, run.notice)
        assertFalse(run.isPlayersTurn)
        assertSame(run, run.next("g1f3"))
        assertEquals(600L, run.timer)

        run = run.tick(3)
        assertNull(run.wrong)
        assertEquals(before.fen, run.fen)
        assertTrue(run.isPlayersTurn)
        assertEquals(notice, run.notice)
        assertNull(run.showMove().notice)
        assertNull(run.next("g1f3").notice)
    }

    @Test
    fun `a wrong move without an idea`() {
        val bare = italian.copy(ideas = List(10) { null })
        assertEquals("Nc3 is a fine move, but it isn't the Italian.", DrillRun.start(bare, 0).next("b1c3").notice)
    }

    @Test
    fun `showing a move counts once`() {
        var run = DrillRun.start(italian, 0).showMove().showMove()
        assertEquals("e2 e4", run.arrow?.let { (from, to) -> "$from $to" })
        assertTrue(run.isShown)
        run = run.next("e2e4")
        assertNull(run.arrow)
        assertFalse(run.isShown)
        while (!run.isComplete) run = if (run.isPlayersTurn) run.next(italian.steps[run.ply].uci) else run.tick(0)
        assertEquals(DrillScore(0, 1, 0), run.score)
    }

    @Test
    fun `an illegal move is no mistake`() {
        val run = DrillRun.start(italian, 0)
        assertSame(run, run.next("e2e5"))
        assertSame(run, run.next("xx"))
    }

    @Test
    fun `a drill for Black begins with White's move`() {
        val philidor = OpeningLine.build("Philidor Defense", pgn("C41", "Philidor Defense"))
        val run = DrillRun.start(philidor, 0)
        assertEquals(Side.BLACK, philidor.side)
        assertFalse(run.isPlayersTurn)
        val next = run.tick(400)
        assertTrue(next.isPlayersTurn)
        assertEquals("0 of 2 Black moves", next.progress)
        assertEquals(Side.BLACK, next.mover)
    }

    @Test
    fun `another order of the moves completes a line`() {
        for (pair in pairs.filter { it.boolean("sameEpd") }) {
            val order = pair.strings("a")
            val line = OpeningLine("Test Line", INITIAL_FEN, Side.BLACK, ucis(pair.strings("b").joinToString(" ")), List(4) { null })
            val board = ucis(order.dropLast(1).joinToString(" ")).last().fen
            val run = DrillRun.start(line, 0).copy(ply = 3, fen = board).next(order.last(), 100)
            assertTrue(run.isComplete)
            assertEquals(DrillScore(0, 0, 100), run.score)
            assertEquals(Fen.epdOf(line.steps.last().fen), Fen.epdOf(run.fen))
        }
    }

    @Test
    fun `the grade of a line in a session`() {
        assertEquals(TrainGrade.GOOD, DrillScore(0, 0, 1).suggested)
        assertEquals(TrainGrade.AGAIN, DrillScore(1, 0, 1).suggested)
        assertEquals(TrainGrade.AGAIN, DrillScore(0, 1, 1).suggested)
        assertEquals("Clean run. Good is suggested.", DrillScore(0, 0, 1).note)
        assertEquals("2 wrong moves and 1 shown move. Again is suggested.", DrillScore(2, 1, 1).note)
    }
}
