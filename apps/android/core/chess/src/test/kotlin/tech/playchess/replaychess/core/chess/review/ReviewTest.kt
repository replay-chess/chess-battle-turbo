package tech.playchess.replaychess.core.chess.review

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Golden
import tech.playchess.replaychess.core.chess.array
import tech.playchess.replaychess.core.chess.child
import tech.playchess.replaychess.core.chess.childOrNull
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.stringOrNull
import tech.playchess.replaychess.core.chess.strings
import java.util.Locale
import kotlin.math.floor
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `apps/web/features/review/{model,moments,copy}.test.ts`, on the fixtures of the web's review screen. */
class ReviewTest {
    private val golden = Golden.json("review.json").jsonObject
    private val states = golden.objects("states").associateBy { it.string("state") }

    private fun dto(state: String) = states.getValue(state).child("dto")

    private fun grades(state: String): GameGrades {
        val dto = dto(state)
        val game = dto.child("game")
        val plies = dto.childOrNull("analysis")?.let {
            GradedPlies(it.int("gradedPlies"), it.int("totalPlies"), ints(it, "evals"), it.string("best"), it.string("j"))
        }
        return GameGrades(ReviewLine(game.string("startFen"), game.int("startPly"), dto.string("moves").split(' ')), plies)
    }

    private fun ints(json: JsonObject, name: String) = json.array(name).map { it.jsonPrimitive.content.toInt() }

    private fun moments(state: String): List<Moment> = dto(state).childOrNull("review")?.objects("moments").orEmpty().map {
        Moment(
            ply = it.int("ply"),
            moveLabel = it.string("moveLabel"),
            playedSan = it.string("playedSan"),
            grade = checkNotNull(MoveGrade.ofKey(it.string("judgement"))),
            bestUci = it.string("bestUci"),
            bestSan = it.string("bestSan"),
            accept = it.strings("accept"),
            line = it.string("line").split(' '),
        )
    }

    private val done = grades("done")
    private val line = done.line

    // Everything that the web's screen shows for its fixtures

    @Test
    fun `positions, evaluations and reasons`() = eachState { state, expected ->
        val grades = grades(state)
        val lines = (0..grades.line.size).map { k ->
            val eval = grades.evalAt(k)
            listOfNotNull(
                grades.line.fenAt(k), grades.line.checkAt(k) ?: "-", eval?.code ?: "-", eval?.words ?: "", number(eval?.barPercent ?: 50.0),
                eval?.score(Side.WHITE), eval?.score(Side.BLACK),
            ) + if (k == grades.line.size) emptyList() else listOf(
                grades.line.textAt(k), grades.line.sideAt(k).wire, grades.gradeAt(k)?.key ?: "-", grades.bestAt(k) ?: "-", grades.reasonAt(k),
            )
        }
        assertEquals(expected.strings("plies"), lines.map { it.joinToString("|") }, state)
    }

    @Test
    fun `the move list and the strip`() = eachState { state, expected ->
        val grades = grades(state)
        fun cell(move: ReviewedMove?) = move?.let { "${it.ply}:${it.text}:${it.grade?.key ?: "-"}" } ?: "-"
        assertEquals(expected.strings("rows"), grades.rows.map { "${it.number} ${cell(it.white)} ${cell(it.black)}" }, state)
        val strips = listOf(-1, 0, 2, 20, grades.line.size - 1).map { ply -> grades.strip(ply).joinToString(" ", transform = ::cell) }
        assertEquals(expected.strings("strips"), strips, state)
    }

    @Test
    fun `the graph`() = eachState { state, expected ->
        val grades = grades(state)
        expected.objects("graphs").forEachIndexed { i, graph ->
            val mine = grades.graph(Side.entries[i])
            assertEquals(graph.string("line"), mine.points.joinToString(" ") { "${tenths(it.x * 540)},${tenths(72 - it.y * 72)}" }, state)
            val ticks = mine.ticks.map { "${String.format(Locale.ROOT, "%.3f", it.x * 540)} ${it.ply} ${it.grade.key}" }
            assertEquals(graph.strings("ticks"), ticks, state)
        }
    }

    @Test
    fun `counts and progress`() = eachState { state, expected ->
        val analysis = dto(state).childOrNull("analysis")
        expected.array("counts").forEachIndexed { i, rows ->
            val counts = checkNotNull(analysis).child("counts")
            val sides = listOf("w", "b").let { if (i == 0) it else it.reversed() }.map { ints(counts, it) }
            val mine = GameGrades.counts(sides[0], sides[1]).map { "${it.grade.key} ${it.you} ${it.opponent}" }
            assertEquals(rows.jsonArray.map { it.jsonPrimitive.content }, mine, state)
        }
        val graded = analysis?.int("gradedPlies") ?: 0
        val total = analysis?.int("totalPlies") ?: 0
        val progress = listOf(AnalysisProgress.of(graded, total), AnalysisProgress.writing(graded, total, WritingStep(2, 3)))
        assertEquals(expected.strings("progress"), progress.map { "${it.percent} ${it.movesDone} ${it.movesTotal}" }, state)
    }

    @Test
    fun `the words around the review`() = eachState { state, expected ->
        val dto = dto(state)
        val opening = dto.child("game").childOrNull("opening")
        assertEquals(expected.string("meta"), ReviewText.meta("Rapid 10+0", opening?.string("eco"), opening?.string("name"), "0–1 resigned"), state)
        dto.childOrNull("review")?.let { review ->
            val summary = review.objects("summary").map { it.string("t") }
            val clean = listOf(true, false).map { ReviewText.clean(it, review.stringOrNull("bestDecision"), summary) }
            assertEquals(expected.strings("clean"), clean, state)
        }
    }

    @Test
    fun `openings and the queue`() {
        golden.array("opening").forEach { pair ->
            val (name, short) = pair.jsonArray.map { it.jsonPrimitive.content }
            assertEquals(short, ReviewText.shortOpening(name))
        }
        val waits = listOf(null, 0.0, 0.4, 20.5, 59.6, 60.0, 89.0, 90.0, 150.0)
        assertEquals(golden.strings("queued"), waits.map(ReviewText::queued))
    }

    @Test
    fun `the board of every phase of a moment`() = eachState { state, expected ->
        val grades = grades(state)
        val boards = mutableListOf<String>()
        val rows = expected.array("boards").filterNot { it is JsonNull }.mapNotNull { it.jsonPrimitive.contentOrNull }
        for (moment in moments(state)) {
            val start = MomentRun(grades.line, moment)
            for (row in rows.filter { it.startsWith("${moment.ply}|") }) {
                val (_, phase, tried, accepted, lineN) = row.split('|')
                fun move(uci: String) = uci.takeIf { it != "-" }?.let { PlayedMove.of(grades.line.fenAt(moment.ply), it) }
                val run = start.copy(phase = PHASES.getValue(phase), tried = move(tried), accepted = move(accepted), linePlies = lineN.toInt())
                boards += listOf(moment.ply, phase, tried, accepted, lineN, text(run.board)).joinToString("|")
            }
            val alternative = start.copy(accepted = PlayedMove.of(grades.line.fenAt(moment.ply), "g1h1"))
            boards += listOf(start.playedText, start.bestText)
            boards += checkNotNull(alternative.foundText).replaceFirst("Kh1", "Qx")
            boards += checkNotNull(start.play(moment.bestUci).foundText)
        }
        assertEquals(rows, boards, state)
    }

    private fun text(board: MomentBoard): String = listOf(
        board.fen, board.lastMove?.let { "${it.first}${it.second}" } ?: "-", board.check ?: "-",
        board.badge?.let { "${board.lastMove?.second}${it.key}${it.label}" } ?: "-",
        board.arrow?.let { "${it.first}${it.second}" }.orEmpty(), board.rings.joinToString(","), board.found ?: "",
        board.mover?.wire ?: "-", board.label, board.evalPosition,
    ).joinToString("|")

    private fun eachState(check: (state: String, expected: JsonObject) -> Unit) = states.forEach(check)

    /** As JavaScript prints it: "50", "74.4". */
    private fun number(x: Double) = x.toString().removeSuffix(".0")

    private fun tenths(x: Double) = String.format(Locale.ROOT, "%.1f", floor(x * 10 + 0.5) / 10)

    // Lines

    @Test
    fun `a move that cannot be played ends the line`() {
        val broken = ReviewLine(INITIAL_FEN, 0, listOf("e2e4", "e7e5", "e1e8", "g1f3"))
        assertEquals(2, broken.size)
        assertEquals(broken.fenAt(2), broken.fenAt(99))
        assertEquals(Square.of("e8"), grades("clean").line.let { it.checkAt(it.size) })
    }

    @Test
    fun `numbers of the moves`() {
        assertEquals("19.Qd2 18…Bg3", "${line.textAt(36)} ${line.textAt(35)}")
        val legend = ReviewLine("r3kb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/R3K2R w KQkq - 1 12", 22, listOf("b5a4", "a8b8"))
        assertEquals("12.Ba4 12…Rb8", "${legend.textAt(0)} ${legend.textAt(1)}")
        val black = ReviewLine("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", 1, listOf("e7e5", "g1f3"))
        assertEquals("1…e5" to Side.BLACK, black.textAt(0) to black.sideAt(0))
        val rows = GameGrades(black, null).rows
        assertNull(rows[0].white)
        assertEquals("1…e5 2.Nf3", "${rows[0].black?.text} ${rows[1].white?.text}")
        assertEquals("After 19.Qd2", line.positionLabel(36))
        assertEquals("Start position", line.positionLabel(-1))
        assertEquals(listOf(53, -1), listOf(999, -7).map(line::nearestPly))
    }

    @Test
    fun `only graded plies have answers`() {
        val running = grades("running")
        assertEquals(MoveGrade.BOOK, running.gradeAt(19))
        assertNull(running.gradeAt(20))
        assertNotNull(running.evalAt(20))
        assertNull(running.evalAt(21))
        assertNull(running.bestAt(36))
        assertEquals("Still analysing this move.", running.reasonAt(36))
        assertNull(GameGrades(line, null).gradeAt(0))
    }

    @Test
    fun `a long game has fewer points`() {
        val evals = List(401) { if (it % 2 == 0) -30 else 30 }
        val graph = GameGrades(line, GradedPlies(400, 400, evals, "", "")).graph(Side.WHITE)
        assertTrue(graph.points.size <= GameGrades.MAX_POINTS + 1)
        assertEquals(1.0, graph.points.last().x)
        assertEquals(21, grades("running").graph(Side.WHITE).points.size)
        assertEquals(EvalGraph(emptyList(), emptyList()), GameGrades(line, null).graph(Side.WHITE))
    }

    // Words

    @Test
    fun `where the engine stopped`() {
        fun failed(startPly: Int, total: Int, at: Int) = ReviewText.failed(startPly, total, at)
        assertEquals("The engine stopped at move 16 of 27. Moves 1 to 15 are graded below.", failed(0, 54, 31))
        assertEquals("The engine stopped at move 2 of 27. Move 1 is graded below.", failed(0, 54, 3))
        assertEquals("The engine stopped at move 1 of 27. No move was graded before it stopped.", failed(0, 54, 0))
        assertEquals("The engine stopped at move 13 of 17. Moves 10 to 12 are graded below.", failed(18, 16, 6))
    }

    @Test
    fun `progress in moves`() {
        assertEquals(AnalysisProgress(37, 23, 61), AnalysisProgress.of(45, 121))
        assertEquals(AnalysisProgress(0, 1, 27), AnalysisProgress.of(0, 54))
        assertEquals(AnalysisProgress(0, 0, 0), AnalysisProgress.of(0, 0))
        assertEquals("Analysing · move 23 of 61", ReviewText.running(AnalysisProgress.of(45, 121)))
        assertEquals(listOf(95, 96, 97, 98, 99), (0..4).map { AnalysisProgress.writing(54, 54, WritingStep(it, 4)).percent })
        assertEquals(listOf(99, 95, 95), listOf(WritingStep(9, 4), WritingStep(0, 0), null).map { AnalysisProgress.writing(54, 54, it).percent })
        assertEquals("Finding your key moments…", ReviewText.writing(null))
        assertEquals("Finding your key moments… · 2 of 4", ReviewText.writing(WritingStep(2, 4)))
        assertEquals("Finding your key moments…", ReviewText.writing(WritingStep(0, 0)))
    }

    @Test
    fun `words for each state`() {
        assertEquals("Trying again in 25 s.", ReviewText.retrying(retryAt = 30_000, now = 5_000))
        assertEquals("Trying again in 1 s.", ReviewText.retrying(retryAt = 5_001, now = 5_000))
        assertEquals("Trying again now.", ReviewText.retrying(retryAt = 1_000, now = 5_000))
        val accuracy = AnalysisState.entries.map { ReviewText.accuracy(it, 85, 89) }
        assertEquals(listOf(null, "Accuracy …", "Accuracy …", "Accuracy 85 · opp 89", null, null), accuracy)
        assertEquals("Accuracy 85", ReviewText.accuracy(AnalysisState.DONE, 85, null))
        assertNull(ReviewText.accuracy(AnalysisState.DONE, null, 89))
        assertEquals("Not graded yet" to null, ReviewText.ungraded(AnalysisState.RUNNING))
        assertEquals("Not graded" to ReviewText.TOO_SHORT, ReviewText.ungraded(AnalysisState.SKIPPED))
        assertEquals("Not graded yet" to "The engine did not reach this move.", ReviewText.ungraded(AnalysisState.FAILED))
        assertEquals("Stockfish 18 · depth 18 · on our server", ReviewText.engine("Stockfish 18", "depth 18"))
        assertEquals("Review · vs tal_fan_77", ReviewText.title("tal_fan_77"))
        val resigned = listOf("You played at 98 accuracy.", "You kept the balance; the game ended by resignation, not on the board.")
        assertEquals(ReviewText.CLEAN, ReviewText.clean(hasLost = true, bestDecision = null, summary = resigned))
    }

    // Moments

    private val moment = moments("done").first()
    private val run = MomentRun(line, moment)

    @Test
    fun `found at once, found later, or as good`() {
        val found = run.play("d1c1")
        assertEquals(listOf(MomentPhase.FOUND, MomentOutcome.FOUND, true, 1), listOf(found.phase, found.outcome, found.isBest, found.attempts))
        assertEquals("You found it: Qc1 is the engine’s move. In the game you played b3.", found.foundText)
        assertSame(found, found.play("c3d5"))
        assertSame(found, found.reveal())

        val tried = run.play("c3d5")
        assertEquals(MomentPhase.TRIED to 1, tried.phase to tried.wrongs)
        assertEquals("Not quite: Nd5 isn’t the move here. Try again, or reveal the answer.", tried.triedText)
        assertEquals(listOf(Square.of("c3"), Square.of("d5")), tried.board.rings)
        assertEquals(run.board.fen, tried.board.fen)
        assertSame(tried, tried.play("a1a8"), "not legal")
        val later = tried.play("d1c1")
        assertEquals(listOf(MomentPhase.FOUND_LATER, MomentOutcome.FOUND_LATER, 2), listOf(later.phase, later.outcome, later.attempts))
        assertNull(later.tried)

        val wide = run.copy(moment = moment.copy(accept = listOf("D1C1", "e3d4"))).play("e3d4")
        assertFalse(wide.isBest)
        assertEquals("You found it: Bd4 is as good as the engine’s Qc1. In the game you played b3.", wide.foundText)
        val promotion = ReviewLine("8/4P1k1/8/8/8/8/8/4K3 w - - 0 1", 0, emptyList())
        val queen = MomentRun(promotion, moment.copy(ply = 0, bestUci = "e7e8q", accept = listOf("e7e8q")))
        assertEquals(MomentPhase.TRIED, queen.play("e7e8n").phase)
        assertEquals(MomentPhase.FOUND, queen.play("E7E8Q").phase)
    }

    @Test
    fun `plans, the answer and the best line`() {
        val picked = run.play("c3d5").pick(PlanChoice.TRADE)
        assertEquals(MomentPhase.PLAN to Side.WHITE, picked.phase to picked.board.mover)
        assertEquals(MomentPhase.TRIED to null, picked.pick(PlanChoice.TRADE).let { it.phase to it.plan })
        assertEquals(MomentPhase.ASK, run.pick(PlanChoice.DEFEND).pick(PlanChoice.DEFEND).phase)
        assertEquals(listOf("Attack", "Defend", "Trade", "Improve a Piece", "Not Sure"), PlanChoice.entries.map { it.label })

        assertSame(run, run.showLine())
        val revealed = picked.reveal()
        assertEquals(listOf(MomentPhase.REVEALED, MomentOutcome.REVEALED, 1), listOf(revealed.phase, revealed.outcome, revealed.attempts))
        assertSame(revealed, revealed.pick(PlanChoice.ATTACK))
        var playing = revealed.showLine()
        val labels = generateSequence(playing) { it.step().takeIf { next -> next !== it } }.onEach { playing = it }.map { it.board.label }.toList()
        assertEquals("Best line from move 17|Best line · Qc1|Best line · Qc1 Nxe3|Best line · Qc1 Nxe3 Qxe3", labels.joinToString("|"))
        assertFalse(playing.isLinePlaying)
        assertEquals(playing, revealed.showLine(skipToEnd = true))
        assertEquals(0, playing.showLine().linePlies, "again from the start")
        assertEquals("Moment 1 of 3 · Move 17", run.header(0, 3))
    }

    @Test
    fun `where the walk goes on`() {
        val saved = listOf(null to false, 2 to false, 3 to false, 2 to true).map { (index, isCompleted) -> MomentRun.resumeIndex(index, isCompleted, 3) }
        assertEquals(listOf(0, 2, 2, 0), saved)
        assertEquals(0, MomentRun.resumeIndex(1, isCompleted = false, moments = 0))
        assertEquals(1, MomentRun.firstOpen(listOf(MomentOutcome.FOUND, null, MomentOutcome.REVEALED)))
        assertNull(MomentRun.firstOpen(listOf(MomentOutcome.FOUND)))
    }

    private companion object {
        val PHASES = mapOf(
            "ask" to MomentPhase.ASK, "tried" to MomentPhase.TRIED, "pickLine" to MomentPhase.PLAN, "found" to MomentPhase.FOUND,
            "found_retry" to MomentPhase.FOUND_LATER, "reveal" to MomentPhase.REVEALED, "line" to MomentPhase.LINE,
        )
    }
}
