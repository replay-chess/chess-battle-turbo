package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rating.GlickoState
import tech.playchess.replaychess.core.chess.rating.PuzzleRatingPreview
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Hint
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Play
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Retry
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.ShowSolution
import tech.playchess.replaychess.core.chess.train.ExerciseEvent.Tick
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `apps/web/features/train/{runner-store,useSessionExtend}.test.ts`. */
class TrainRunTest {
    private val bank = TrainItems.bank
    private val puzzles = TrainItems.puzzles

    private fun start(items: List<Exercise> = bank) = TrainRun.start(items, now = 0)

    private fun stream(items: List<Exercise> = puzzles) =
        TrainRun.start(items, now = 0, solveStreak = 4, rating = TrainItems.rating, isStream = true)

    private fun TrainRun.after(vararg events: ExerciseEvent) = events.fold(this) { run, event -> run.after(event) }

    /** Plays the whole line of the exercise on the board. */
    private fun TrainRun.solved(): TrainRun {
        val moves = assertNotNull(current).solution.mapIndexed { ply, uci -> if (ply % 2 == 0) Play(uci) else Tick }
        val begun = if (state?.phase == ExercisePhase.SETUP) after(Tick) else this
        return begun.after(*moves.toTypedArray())
    }

    private fun TrainRun.shown(): TrainRun {
        var run = (if (state?.phase == ExercisePhase.SETUP) after(Tick) else this).after(ShowSolution)
        while (run.state?.isGraded == false) run = run.after(Tick)
        return run
    }

    private fun TrainRun.graded(grade: TrainGrade, now: Long): TrainRun = graded(assertNotNull(result(grade, now)), now)

    private fun ids(items: List<Exercise>) = items.joinToString(" ") { it.id }

    @Test
    fun `a session with Good, Hard and Again`() {
        var run = start().solved()
        assertTrue(assertNotNull(run.result(TrainGrade.GOOD, 1_000)).flags.isFirstTry)
        run = run.graded(TrainGrade.GOOD, 1_000)
        assertEquals("2 of 3", run.progress)

        run = run.after(Hint).solved()
        assertEquals(TrainGrade.HARD, run.view?.suggested)
        run = run.graded(TrainGrade.GOOD, 2_000)

        run = run.after(Play(assertNotNull(bank[2].gameMove))).shown().graded(TrainGrade.AGAIN, 3_000)
        assertEquals("i1 i2 i3 i3b", ids(run.items))
        assertEquals(3, run.index)
        assertTrue(assertNotNull(run.current).isSecondPass)
        assertEquals("i3", run.current?.copyOf)

        run = run.shown().graded(TrainGrade.AGAIN, 4_000)
        assertEquals("i1 i2 i3 i3b", ids(run.items), "the second pass never comes back")
        assertTrue(run.isDone)
        assertEquals(4, run.results.size)
        assertEquals("4 of 4", run.progress)
        assertNull(run.current)
        assertNotNull(run.view, "the last board stays")
    }

    @Test
    fun `Again with items left comes three items later`() {
        val run = start(bank + bank.mapIndexed { i, it -> it.copy(id = "j$i") }).shown().graded(TrainGrade.AGAIN, 10)
        assertEquals("i1 i2 i3 j0 i1b j1 j2", ids(run.items))
    }

    @Test
    fun `Again in practice comes back too, but nothing comes back without a schedule`() {
        val run = start(bank.map { it.copy(isScheduled = false) }).shown().graded(TrainGrade.AGAIN, 10)
        assertEquals("i1 i2 i3", ids(run.items))
    }

    @Test
    fun `a grade needs a finished exercise`() {
        val run = start()
        assertNull(run.result(TrainGrade.GOOD, 10))
        val result = assertNotNull(run.solved().result(TrainGrade.EASY, 7_500))
        assertEquals(7_500, result.timeMillis)
        assertTrue(result.isSolved)
        assertSame(run, run.graded(result.copy(exercise = bank[1]), 10), "a grade for another exercise")
        assertEquals(3_600_000, run.solved().result(TrainGrade.EASY, 9_999_999)?.timeMillis)
        assertEquals(0, run.solved().result(TrainGrade.EASY, -5)?.timeMillis, "the clock of the phone went back")
    }

    @Test
    fun `what an attempt reports`() {
        val result = assertNotNull(start().after(Play("b2b3"), Retry, Hint).solved().result(TrainGrade.HARD, 5_000))
        assertEquals("i1", result.exercise.id)
        assertEquals(SolveFlags(shown = false, wrongs = 1, hints = 1), result.flags)
        assertEquals(TrainGrade.AGAIN, result.flags.suggested)
        assertEquals(TrainGrade.HARD, result.grade)
        assertEquals(listOf("b2b3"), result.wrongMoves)
        assertFalse(result.flags.isFirstTry)
    }

    @Test
    fun `a broken item is passed over and named once`() {
        val broken = bank[0].copy(id = "broken", solution = listOf("a1a8"))
        val run = start(listOf(broken) + bank)
        assertEquals(listOf("broken"), run.broken)
        assertEquals("i1", run.current?.id)
        assertNotNull(run.view)
        val none = start(listOf(broken))
        assertTrue(none.isDone)
        assertNull(none.view)
    }

    @Test
    fun `a resumed session knows the grades that were not sent yet`() {
        val queued = listOf(QueuedGrade("i2", TrainGrade.GOOD, 2), QueuedGrade("i1", TrainGrade.AGAIN, 1))
        val run = TrainRun.start(bank, now = 0, queued = queued)
        assertEquals("i1 i2 i3 i1b", ids(run.items))
        assertEquals(2, run.index)

        val twice = TrainRun.start(bank, now = 0, queued = listOf(QueuedGrade("i1", TrainGrade.AGAIN, 1), QueuedGrade("i1", TrainGrade.AGAIN, 2)))
        assertEquals("i1 i2 i3 i1b", ids(twice.items))

        // The second pass was graded, too.
        val all = listOf("i1" to TrainGrade.AGAIN, "i2" to TrainGrade.GOOD, "i3" to TrainGrade.GOOD, "i1b" to TrainGrade.GOOD)
        assertTrue(TrainRun.start(bank, 0, queued = all.mapIndexed { i, (id, grade) -> QueuedGrade(id, grade, i.toLong()) }).isDone)

        assertEquals(1, TrainRun.start(bank, now = 0, resumeIndex = 1, queued = listOf(QueuedGrade("other", TrainGrade.GOOD, 1))).index)
        assertTrue(TrainRun.start(bank, now = 0, resumeIndex = 9).isDone)
    }

    @Test
    fun `the puzzle rating moves with the solve and not with the grade`() {
        var run = stream().solved()
        val expected = PuzzleRatingPreview.of(TrainItems.rating, assertNotNull(puzzles[0].rating), 1.0)
        assertEquals(expected.next, run.rating)
        assertTrue(assertNotNull(run.ratingDelta) > 0)
        assertEquals(5, run.solveStreak)

        run = run.graded(TrainGrade.GOOD, 100)
        assertNull(run.ratingDelta, "it belongs to the solved puzzle")
        assertEquals(expected.next, run.rating)

        run = run.shown()
        assertTrue(assertNotNull(run.ratingDelta) < 0)
        assertEquals(0, run.solveStreak)

        val server = GlickoState(1418.37, 81.2, 0.0601)
        assertEquals(server, run.withServerRating(server).rating)
        assertNull(start().withServerRating(server).rating, "a session without a rating stays without")
    }

    @Test
    fun `the second pass moves neither the rating nor the streak`() {
        for (isMissed in listOf(false, true)) {
            var run = stream().shown().graded(TrainGrade.AGAIN, 100)
            while (run.current?.isSecondPass == false) run = run.solved().graded(TrainGrade.GOOD, 200)
            assertEquals("i1b", run.current?.id)
            val after = if (isMissed) run.shown() else run.solved()
            assertEquals(run.rating, after.rating)
            assertEquals(run.solveStreak, after.solveStreak)
            assertNull(after.ratingDelta)
        }
    }

    @Test
    fun `a wrong move ends the streak at once`() {
        val run = stream().after(Tick, Play("a2a3"))
        assertEquals(ExercisePhase.WRONG, run.state?.phase)
        assertEquals(0, run.solveStreak)
        assertEquals(TrainItems.rating, run.rating, "the rating waits for the end")
    }

    @Test
    fun `practice moves no rating`() {
        val run = TrainRun.start(puzzles, now = 0, rating = TrainItems.rating, isPractice = true).solved()
        assertEquals(TrainItems.rating, run.rating)
        assertNull(run.ratingDelta)
    }

    @Test
    fun `a stream waits for more items`() {
        var run = stream(puzzles.take(1)).extending().solved().graded(TrainGrade.GOOD, 10)
        assertFalse(run.isDone)
        assertNull(run.current)
        run = run.extended(TrainItems.more, hasMore = true, now = 20)
        assertFalse(run.isDone)
        assertEquals("i11", run.current?.id)
        assertNotNull(run.state)
        assertEquals(TrainStream.OPEN, run.stream)
    }

    @Test
    fun `a stream that fails ends with the items it has`() {
        val run = stream(puzzles.take(1)).extending().solved().graded(TrainGrade.GOOD, 10)
        assertTrue(run.extendFailed(isOver = false).isDone)
        assertEquals(TrainStream.FAILED, run.extendFailed(isOver = false).stream)
        assertEquals(TrainStream.CLOSED, run.extendFailed(isOver = true).stream)
    }

    @Test
    fun `an answer with nothing new closes the stream`() {
        val run = stream().extending()
        assertEquals(TrainStream.LOADING, run.stream)
        val next = run.extended(puzzles.takeLast(2), hasMore = true, now = 1)
        assertEquals(TrainStream.CLOSED, next.stream)
        assertEquals(puzzles.size, next.items.size)
    }

    @Test
    fun `when to ask for more and after which item`() {
        val many = List(12) { puzzles[it % puzzles.size].copy(id = "p$it") }
        assertNull(stream(many).copy(index = 8).extendAfter)
        assertEquals("p11", stream(many).copy(index = 9).extendAfter)
        assertNull(stream(many).copy(index = 9).extendFailed(isOver = true).extendAfter)
        assertNull(stream(many).copy(index = 9).extending().extendAfter, "asked already")

        // The server does not know the place of a second pass.
        val again = many + many[7].copy(id = "p7b", isSecondPass = true)
        assertEquals("p11", stream(again).copy(index = 11).extendAfter)
    }

    @Test
    fun `skipping and ending`() {
        val run = start().skipped(5)
        assertEquals(listOf("i1"), run.skipped)
        assertEquals("i2", run.current?.id)
        assertEquals("i3", run.upcoming?.id)
        val ended = run.ended()
        assertTrue(ended.isDone)
        assertNull(ended.current)
        assertNull(ended.view?.mover)
        assertSame(ended, ended.after(Hint))
    }

    @Test
    fun `an empty session is over`() {
        val run = start(emptyList())
        assertTrue(run.isDone)
        assertEquals("0 of 0", run.progress)
    }
}
