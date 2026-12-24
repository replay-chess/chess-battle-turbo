package tech.playchess.replaychess.core.chess.train

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.Golden
import tech.playchess.replaychess.core.chess.child
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.strings
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Hint
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Play
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Retry
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.ShowSolution
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Tick
import kotlin.math.roundToInt
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `apps/web/features/train/machine.test.ts`, and random clicks through real puzzles with the web's answers. */
class ExerciseRunTest {
    /** Qc1 Nxe3 Qxe3; the game went b3. */
    private val qc1 = TrainItems.bank[0]

    /** Rxf5 Bh2+ Kh1; the game went Qd2. */
    private val rxf5 = TrainItems.bank[1]

    /** After Qd5: Nc7+ Kd8 Nxd5. */
    private val fork = TrainItems.puzzles[0]

    private fun square(name: String) = assertNotNull(Square.parse(name))

    @Test
    fun `an exercise is checked before it is shown`() {
        val puzzle = prepared(fork)
        assertEquals("Qd5", puzzle.setup?.san)
        assertEquals(listOf("Nc7+", "Kd8", "Nxd5"), puzzle.line.map { it.san })
        assertEquals(Side.WHITE, puzzle.side)
        assertEquals(square("e8"), puzzle.line[0].checkSquare)
        assertNull(prepared(qc1).setup)
        assertEquals(qc1.fen, prepared(qc1).baseFen)

        assertNull(PreparedExercise.of(qc1.copy(solution = listOf("a1a8"))))
        assertNull(PreparedExercise.of(qc1.copy(solution = emptyList())))
        assertNull(PreparedExercise.of(fork.copy(setup = "e2e4")))
        assertNull(PreparedExercise.of(qc1.copy(fen = "not a fen")))
        assertEquals(emptySet(), prepared(qc1.copy(accept = listOf("a1a8"))).accept, "dropped, not broken")
    }

    @Test
    fun `best, accepted and wrong moves`() {
        val moment = prepared(
            qc1.copy(kind = ExerciseKind.REVIEW_POSITION, solution = listOf("d1c1"), accept = listOf("d1d2", "d1e1")),
        )
        assertEquals(Verdict.BEST, moment.judge(0, "D1C1"))
        assertEquals(Verdict.ACCEPTED, moment.judge(0, "d1d2"))
        assertEquals(Verdict.WRONG, moment.judge(0, "b2b3"))
        val promotion = prepared(qc1.copy(fen = "8/4P3/8/8/8/8/k7/7K w - - 0 1", solution = listOf("e7e8q"), accept = emptyList()))
        assertEquals(Verdict.BEST, promotion.judge(0, "e7e8q"))
        assertEquals(Verdict.WRONG, promotion.judge(0, "e7e8n"))
    }

    @Test
    fun `a puzzle solved at the first try`() {
        val puzzle = prepared(fork)
        var run = puzzle.play()
        assertEquals(ExercisePhase.SETUP, run.phase)
        assertEquals(400L, run.timer)
        assertEquals("Watch the last move…", puzzle.view(run).status)
        assertEquals(fork.fen, puzzle.view(run).fen)

        run = puzzle.play(Tick, from = run)
        assertNull(run.timer)
        puzzle.view(run).let {
            assertEquals("White to move", it.status)
            assertEquals(Side.WHITE, it.mover)
            assertEquals(square("d8") to square("d5"), it.lastMove)
        }

        run = puzzle.play(Play("b5c7"), from = run)
        assertEquals(ExercisePhase.REPLY, run.phase)
        assertEquals(450L, run.timer)
        assertEquals("Good. Black replies…", puzzle.view(run).status)
        assertNull(puzzle.view(run).mover)
        assertSame(run, puzzle.play(Play("c7d5"), from = run))
        assertSame(run, puzzle.play(Retry, from = run))

        run = puzzle.play(Tick, from = run)
        assertEquals("Keep going: White to move", puzzle.view(run).status)

        run = puzzle.play(Play("c7d5"), from = run)
        assertEquals(ExercisePhase.GRADED, run.phase)
        puzzle.view(run).let {
            assertEquals("Correct.", it.status)
            assertEquals(TrainGrade.GOOD, it.suggested)
            assertEquals("Solved first time. Pick Easy if it felt instant.", it.gradeNote)
            assertEquals(mapOf(square("d5") to ExerciseMark.SOLVED), it.marks)
            assertEquals(square("d5") to SolvedBadge.BEST, it.badge)
            assertEquals(CoachLine(fork.words.correct, CoachTone.GOOD, isVerified = true), it.coach)
        }
        assertEquals(1.0, run.flags(fork.kind).score)
        assertTrue(run.flags(fork.kind).isFirstTry)
    }

    @Test
    fun `a move before the player's turn changes nothing`() {
        val puzzle = prepared(fork)
        val run = puzzle.play()
        assertSame(run, puzzle.play(Play("b5c7"), from = run))
        assertFalse(run.isPlayersTurn)
    }

    @Test
    fun `the first hint is the piece and the second the arrow`() {
        val exercise = prepared(rxf5)
        var run = exercise.play(Hint)
        exercise.view(run).let {
            assertEquals(square("f1"), it.hintRing)
            assertNull(it.hintArrow)
            assertEquals(rxf5.words.hint, it.coach?.text)
            assertEquals("Show Arrow", it.hintLabel)
            assertEquals("Hint used · counts as Hard", it.hintNote)
            assertTrue(it.canHint)
        }
        run = exercise.play(Hint, from = run)
        exercise.view(run).let {
            assertEquals(square("f1") to square("f5"), it.hintArrow)
            assertEquals("${rxf5.words.hint} The arrow shows the move.", it.coach?.text)
            assertEquals("Hint Used", it.hintLabel)
            assertFalse(it.canHint)
        }
        assertSame(run, exercise.play(Hint, from = run))
        run = exercise.play(Play("f1f5"), Tick, Play("g1h1"), from = run)
        assertEquals(TrainGrade.HARD, exercise.view(run).suggested)
        assertEquals("Solved with a hint, so Hard is suggested.", exercise.view(run).gradeNote)
        assertEquals(0.5, run.flags(rxf5.kind).score)
    }

    @Test
    fun `the move of the game has its own words`() {
        val exercise = prepared(rxf5)
        var run = exercise.play(Play("d1d2"))
        assertEquals(ExercisePhase.WRONG, run.phase)
        exercise.view(run).let {
            assertEquals("Not quite.", it.status)
            assertEquals(CoachLine(assertNotNull(rxf5.words.wrongGameMove), CoachTone.BAD, isVerified = true), it.coach)
            assertEquals(mapOf(square("d1") to ExerciseMark.WRONG_FROM, square("d2") to ExerciseMark.WRONG_TO), it.marks)
            assertTrue(it.isStreakReset)
            assertNull(it.mover)
        }
        assertEquals(listOf("d1d2"), run.wrongMoves)

        run = exercise.play(Retry, from = run)
        assertEquals(ExercisePhase.SOLVE, run.phase)
        assertEquals(rxf5.fen, exercise.view(run).fen)

        run = exercise.play(Play("a2a3"), from = run)
        assertEquals(CoachLine("Not the move. ${rxf5.words.hint}", CoachTone.BAD, isVerified = false), exercise.view(run).coach)

        run = exercise.play(Retry, Play("f1f5"), Tick, Play("g1h1"), from = run)
        assertEquals(TrainGrade.AGAIN, exercise.view(run).suggested)
        assertEquals("2 wrong tries, so Again is suggested.", exercise.view(run).gradeNote)
    }

    @Test
    fun `the solution plays itself`() {
        val exercise = prepared(qc1)
        var run = exercise.play(Play("b2b3"), ShowSolution)
        assertEquals(ExercisePhase.SOLUTION, run.phase)
        assertEquals(600L, run.timer)
        assertEquals(qc1.fen, exercise.view(run).fen, "the wrong move is taken back")
        assertEquals("Here is the solution", exercise.view(run).status)
        run = exercise.play(Tick, Tick, Tick, from = run)
        exercise.view(run).let {
            assertEquals("Solution shown", it.status)
            assertEquals(mapOf(square("e3") to ExerciseMark.SHOWN), it.marks)
            assertNull(it.badge)
            assertEquals(TrainGrade.AGAIN, it.suggested)
            assertEquals(CoachTone.IDLE, it.coach?.tone)
        }
    }

    @Test
    fun `a good move that is not the best one`() {
        val exercise = prepared(qc1.copy(kind = ExerciseKind.REVIEW_POSITION, solution = listOf("d1c1"), accept = listOf("d1d2")))
        val run = exercise.play(Play("d1d2"))
        assertEquals("d1d2", run.accepted?.uci)
        exercise.view(run).let {
            assertEquals(TrainGrade.GOOD, it.suggested)
            assertEquals("Good enough. The engine's best was Qc1.", it.gradeNote)
            assertEquals(square("d2") to SolvedBadge.GOOD, it.badge)
        }
    }

    @Test
    fun `at most ten wrong moves are sent`() {
        val exercise = prepared(qc1)
        val events = List(12) { listOf(Play(if (it % 2 == 1) "a2a3" else "a2a4"), Retry) }.flatten()
        val run = exercise.play(*events.toTypedArray())
        assertEquals(12, run.wrongs)
        assertEquals(10, run.wrongMoves.size)
    }

    @Test
    fun `any mate solves a mating move`() {
        val mate = prepared(fork.copy(fen = "7k/5ppp/8/8/8/8/5PPP/RR4K1 b - - 0 1", setup = "h8g8", solution = listOf("a1a8")))
        assertEquals(Verdict.ACCEPTED, mate.judge(0, "b1b8"))
        assertEquals(Verdict.WRONG, mate.judge(0, "a1a7"))
        val run = mate.play(Tick, Play("b1b8"))
        assertTrue(run.isGraded)
        assertEquals(TrainGrade.GOOD, mate.view(run).suggested)
        assertEquals(1.0, run.flags(fork.kind).score)
        assertEquals(run.accepted?.fen, mate.view(run).fen)

        val later = prepared(
            fork.copy(fen = "6k1/5ppp/8/8/8/8/n4PPP/RR4K1 w - - 0 1", setup = null, solution = listOf("a1a2", "g8h8", "b1b8")),
        )
        val end = later.play(Play("a1a2"), Tick, Play("a2a8"))
        assertTrue(end.isGraded)
        assertEquals(0, end.wrongs)
        assertEquals(3, end.ply)
    }

    @Test
    fun `nothing is given away before the first try`() {
        val exercise = prepared(rxf5)
        assertFalse(exercise.play().hasTried)
        assertFalse(exercise.play(Hint).hasTried)
        assertTrue(exercise.play(Play("d1d2")).hasTried)
        assertTrue(exercise.play(Play("d1d2"), Retry).hasTried)
        assertTrue(exercise.play(Play("f1f5")).hasTried)
        assertTrue(exercise.play(ShowSolution).hasTried)
    }

    @Test
    fun `a later move has a hint of its own`() {
        val hints = TrainItems.json.strings("forkStepHints")
        val exercise = prepared(fork.copy(words = fork.words.copy(stepHints = listOf(fork.words.hint, hints[1]))))
        val second = arrayOf(Tick, Play("b5c7"), Tick)
        var run = exercise.play(*second, Hint)
        assertEquals(square("c7"), exercise.view(run).hintRing)
        assertEquals(CoachLine(hints[1], CoachTone.IDLE, isVerified = true), exercise.view(run).coach)
        assertContains(hints[1], "on c7")
        run = exercise.play(Hint, from = run)
        assertEquals("${hints[1]} The arrow shows the move.", exercise.view(run).coach?.text)
        run = exercise.play(*second, Play("a1b1"))
        assertEquals(CoachLine("Not the move. ${hints[1]}", CoachTone.BAD, isVerified = false), exercise.view(run).coach)

        // Items made before there were such hints.
        val old = prepared(fork.copy(words = fork.words.copy(stepHints = emptyList())))
        assertEquals(CoachLine(ExerciseView.LATER_STEP_HINT, CoachTone.IDLE, isVerified = false), old.view(old.play(*second, Hint)).coach)
    }

    @Test
    fun `the colours of the web`() {
        fun color(red: Int, green: Int, blue: Int, alpha: Double) =
            ((alpha * 255).roundToInt().toLong() shl 24) or (red.toLong() shl 16) or (green.toLong() shl 8) or blue.toLong()
        assertEquals(color(210, 120, 110, 0.45), ExerciseMark.WRONG_FROM.color)
        assertEquals(color(210, 120, 110, 0.55), ExerciseMark.WRONG_TO.color)
        assertEquals(color(110, 187, 140, 0.5), ExerciseMark.SOLVED.color)
        assertEquals(color(120, 160, 210, 0.45), ExerciseMark.SHOWN.color)
        assertEquals(color(3, 105, 161, 0.9), ExerciseView.HINT_RING_COLOR)
        assertEquals(color(3, 105, 161, 1.0), ExerciseView.HINT_ARROW_COLOR)
    }

    @Test
    fun `random clicks give the web's views`() {
        val runs = TrainItems.json.objects("runs")
        assertEquals(120, runs.size)
        for ((i, golden) in runs.withIndex()) {
            val exercise = prepared(TrainItems.exercise(golden.child("item")).copy(id = "g$i", gameMove = golden.string("gameMove")))
            var run = ExerciseRun.start(exercise)
            val lines = arrayListOf(line(exercise, run))
            for (event in golden.strings("events")) {
                run = run.after(event(event), exercise)
                lines += line(exercise, run)
            }
            assertEquals(golden.string("end"), phase(run))
            assertEquals(golden.string("answers"), Golden.hash(lines), "run $i\n${lines.joinToString("\n")}")
        }
    }

    private fun event(name: String): ExerciseEvent = when (name) {
        "tick" -> Tick
        "hint" -> Hint
        "retry" -> Retry
        "solution" -> ShowSolution
        else -> Play(name.removePrefix("move "))
    }

    private fun phase(run: ExerciseRun) = if (run.phase == ExercisePhase.SOLUTION) "sol" else run.phase.name.lowercase()

    /** One line of `trainerRun` in `golden/make-fixtures.mts`. */
    private fun line(exercise: PreparedExercise, run: ExerciseRun): String {
        val view = exercise.view(run)
        val flags = run.flags(exercise.exercise.kind)
        fun pair(squares: Pair<Square, Square>?) = squares?.let { "${it.first}${it.second}" }
        val marks = view.marks.entries.map { (square, mark) ->
            val color = mark.color
            "$square=rgba(${color shr 16 and 255},${color shr 8 and 255},${color and 255},${webAlpha.getValue(mark)})"
        }
        return listOf(
            phase(run), run.ply, run.hints, run.wrongs, run.wrongMoves.joinToString(","), run.shown,
            view.fen, pair(view.lastMove) ?: "-", view.checkSquare ?: "-",
            marks.sorted().joinToString(","), view.hintRing ?: "", pair(view.hintArrow).orEmpty(),
            view.badge?.let { (square, badge) -> "$square${badge.name.lowercase()}" } ?: "-",
            view.mover?.wire ?: "-", view.status,
            view.coach?.let { "${it.text}/${it.tone.name.lowercase()}/${it.isVerified}" } ?: "-",
            view.hintNote ?: "-", view.hintLabel, !view.canHint, view.suggested?.wire ?: "-", view.gradeNote ?: "-", view.isStreakReset,
            run.hasTried, flags.acceptedNonBest, if (flags.score == 0.5) "0.5" else flags.score.toInt(), flags.isFirstTry,
        ).joinToString("|")
    }

    private val webAlpha = mapOf(
        ExerciseMark.WRONG_FROM to "0.45",
        ExerciseMark.WRONG_TO to "0.55",
        ExerciseMark.SOLVED to "0.5",
        ExerciseMark.SHOWN to "0.45",
    )

    /** 04 §12: "every puzzle … through 'prepare' (none may be broken)". */
    @Test
    fun `every puzzle of the fixtures can be played`() {
        var puzzles = 0
        val folder = Fixtures.file("packages/chess-fixtures/puzzles")
        val files = folder.walk().filter { it.extension == "json" }.sorted().toList()
        for (file in files) {
            val json = Json.parseToJsonElement(file.readText()).jsonObject
            for (row in rows(json) ?: continue) {
                val (id, fen, moves) = row
                val ucis = moves.split(' ')
                val exercise = Exercise(id, ExerciseKind.PUZZLE, fen, setup = ucis.first(), solution = ucis.drop(1))
                val prepared = assertNotNull(PreparedExercise.of(exercise), "$id in ${file.name}")
                val replies = List(prepared.line.size / 2) { listOf(Play(prepared.line[2 * it].uci), Tick) }.flatten()
                assertTrue(prepared.play(Tick, *replies.toTypedArray(), Play(prepared.line.last().uci)).isGraded, id)
                puzzles++
            }
        }
        assertTrue(puzzles > 1_000, "$puzzles puzzles in ${files.size} files")
    }

    /** ID, FEN, moves … of a file by theme or of a shard. The manifest has none. */
    private fun rows(json: JsonObject): List<List<String>>? =
        (json["with"] ?: json["p"])?.jsonArray?.map { row -> row.jsonArray.map { it.jsonPrimitive.content } }
}
