package tech.playchess.replaychess.feature.train

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.ExercisePhase
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.AttemptResult
import tech.playchess.replaychess.core.data.model.AttemptResults
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.ItemKind
import tech.playchess.replaychess.core.data.model.OpeningDrill
import tech.playchess.replaychess.core.data.model.OpeningPlies
import tech.playchess.replaychess.core.data.model.SessionKind
import tech.playchess.replaychess.core.data.model.ThemeProgress
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class RunnerTest {
    private suspend fun Bench.runner(scope: CoroutineScope, ref: String = DAILY, change: (TrainSession) -> TrainSession = { it }): Runner =
        Runner(change(session(ref)), emptyList(), kit, scope).also { this.scope.runCurrent() }

    /** What the runner says, as it says it. */
    private fun Bench.listen(runner: Runner, scope: CoroutineScope): List<RunnerNews> {
        val news = mutableListOf<RunnerNews>()
        scope.launch { runner.news.collect { news += it } }
        this.scope.runCurrent()
        return news
    }

    /** Plays every right move of the item on the board. */
    private fun Bench.solve(runner: Runner) {
        repeat(200) {
            val run = runner.state.value.run
            val state = run.state ?: return
            if (state.isGraded) return
            if (state.isPlayersTurn) runner.play(checkNotNull(UciMove.parse(checkNotNull(run.prepared).line[state.ply].uci)))
            scope.advanceTimeBy(100)
            scope.runCurrent()
        }
        error("not solved")
    }

    @Test
    fun `a clean solve, Good suggested, the answer is on the disk before the next item`() = bench { scope ->
        val runner = runner(scope)
        val news = listen(runner, scope)
        assertEquals("Mistake Bank · 1 of 10", runner.state.value.title)
        solve(runner)
        val solved = runner.state.value
        assertEquals("Correct.", solved.status)
        assertEquals("Streak 1", solved.streakLine)
        val view = assertNotNull(solved.view)
        assertNotNull(view.badge)
        assertEquals("GOOD", view.suggested?.name)
        assertTrue(SoundCue.Move in cues)
        runner.grade(Grade.Good)
        this.scope.runCurrent()
        val attempt = TrainingOutbox.attemptOf(outbox.added.single())
        assertEquals(listOf("a1", DAILY), listOf(attempt.itemId, attempt.sessionRef))
        assertTrue(attempt.firstTry && attempt.solved)
        assertEquals(1, runner.state.value.run.index)
        assertEquals(RunnerNews.ComesBack("Back in 7 days"), news.first())
        assertEquals(9, session.badges.bankDue)
        assertEquals(1, analytics.named("train_item_graded").size)
    }

    @Test
    fun `before the first try nothing gives the answer away`() = bench { scope ->
        val runner = runner(scope)
        val view = assertNotNull(runner.state.value.view)
        assertNull(view.coach)
        assertNull(view.hintRing)
        assertNull(view.hintArrow)
        assertNull(view.badge)
        val spoken = analytics.events.toString()
        val item = runner.state.value.session.items.first()
        assertFalse(item.fen in spoken || item.solution.first() in spoken || checkNotNull(item.cardRef) in spoken)
    }

    @Test
    fun `a wrong move ends the streak, Again brings the item back three later`() = bench { scope ->
        val runner = runner(scope)
        // A quiet king move that is not the answer.
        runner.play(checkNotNull(UciMove.parse("c1b1")))
        assertEquals(ExercisePhase.WRONG, runner.state.value.phase)
        assertTrue(runner.state.value.isStreakReset)
        runner.tryAgain()
        solve(runner)
        assertEquals("AGAIN", runner.state.value.view?.suggested?.name)
        val count = runner.state.value.run.items.size
        runner.grade(Grade.Again)
        this.scope.runCurrent()
        val state = runner.state.value
        assertEquals(count + 1, state.run.items.size)
        val second = assertNotNull(state.itemOf(state.run.items[4]))
        assertEquals("a1b" to 2, second.itemId to second.pass)
        assertEquals("c1b1", TrainingOutbox.attemptOf(outbox.added.single()).wrongMovesUci.single())
    }

    @Test
    fun `a hint counts as Hard, the solution plays itself and ends the streak`() = bench { scope ->
        val runner = runner(scope)
        runner.hint()
        assertNotNull(runner.state.value.view?.hintRing)
        assertEquals("Show Arrow", runner.state.value.view?.hintLabel)
        runner.hint()
        assertNotNull(runner.state.value.view?.hintArrow)
        solve(runner)
        assertEquals("HARD", runner.state.value.view?.suggested?.name)
        runner.grade(Grade.Hard)
        this.scope.runCurrent()
        runner.showSolution()
        this.scope.advanceTimeBy(20_000)
        this.scope.runCurrent()
        assertTrue(runner.state.value.isGraded)
        assertNull(runner.state.value.view?.badge)
        assertTrue(runner.state.value.isStreakReset)
        runner.grade(Grade.Again)
        assertTrue(TrainingOutbox.attemptOf(outbox.added.last()).solutionShown)
    }

    @Test
    fun `a full disk keeps the item`() = bench { scope ->
        val runner = runner(scope)
        val news = listen(runner, scope)
        solve(runner)
        outbox.isFull = true
        runner.grade(Grade.Good)
        this.scope.runCurrent()
        assertEquals(listOf<RunnerNews>(RunnerNews.NotSaved), news)
        assertEquals(0, runner.state.value.run.index)
        assertFalse(runner.state.value.isGrading)
    }

    @Test
    fun `leaving and coming back goes on behind the last answer`() = bench { scope ->
        val runner = runner(scope)
        solve(runner)
        runner.grade(Grade.Again)
        this.scope.runCurrent()
        runner.skip()
        this.scope.runCurrent()
        val kept = checkNotNull(api.cached(TrainApi.session(DAILY))).data
        val again = Runner(kept, emptyList(), kit, scope)
        assertEquals(2, again.state.value.run.index)
        assertEquals(runner.state.value.run.items.map { it.id }, again.state.value.run.items.map { it.id })
        assertTrue(api.sent.any { it.path.endsWith("/skip") })
    }

    @Test
    fun `a broken item is skipped and reported`() = bench { scope ->
        val runner = runner(scope) { s -> s.copy(items = s.items.mapIndexed { i, item -> if (i == 0) item.copy(solution = listOf("a1a1")) else item }) }
        val news = listen(runner, scope)
        assertEquals(1, runner.state.value.run.broken.size)
        assertEquals("a2", runner.state.value.item?.itemId)
        assertEquals(listOf<RunnerNews>(RunnerNews.SkippedBroken), news)
        val all = runner(scope) { s -> s.copy(items = s.items.map { it.copy(solution = listOf("a1a1")) }) }
        assertTrue(all.state.value.isDone)
        assertNull(all.state.value.item)
    }

    @Test
    fun `puzzles move the rating before the grade, and more arrive before the end`() = bench { scope ->
        val runner = runner(scope, PUZZLES) { it.copy(resumeIndex = it.items.size - 3) }
        assertTrue(runner.state.value.run.items.size > 10, "${runner.state.value.run.items.size}")
        this.scope.advanceTimeBy(3_000)
        val before = checkNotNull(runner.state.value.run.rating).rating
        solve(runner)
        assertNotEquals(before, runner.state.value.run.rating?.rating)
        assertTrue(runner.state.value.streakLine.startsWith("Rating "))
    }

    @Test
    fun `without more puzzles the session says so`() = bench { scope ->
        api.answer = { if (it.path.endsWith("/extend")) throw noNetwork else null }
        val runner = runner(scope, PUZZLES) { it.copy(resumeIndex = it.items.size - 1) }
        solve(runner)
        runner.grade(Grade.Good)
        this.scope.runCurrent()
        assertTrue(runner.state.value.isDone || runner.state.value.ranDry)
    }

    @Test
    fun `the last grade ends the session with a summary`() = bench { scope ->
        val runner = runner(scope) { it.copy(resumeIndex = 9) }
        solve(runner)
        runner.grade(Grade.Good)
        this.scope.runCurrent()
        assertTrue(runner.state.value.isDone)
        assertEquals("Session done · 10 of 10 graded. Next reviews are scheduled.", runner.state.value.doneText)
        assertEquals(RunnerExit.Summary(10), runner.end(EndReason.Done))
        assertNotNull(api.cached(TrainApi.summary(DAILY)))
        assertEquals(1, analytics.named("train_session_completed").size)
    }

    @Test
    fun `nothing answered leads back, and without a connection the answers stay safe`() = bench { scope ->
        val runner = runner(scope)
        assertEquals(RunnerExit.Leave, runner.end(EndReason.User))
        solve(runner)
        runner.grade(Grade.Good)
        api.answer = { throw noNetwork }
        assertEquals(RunnerExit.Offline, runner.end(EndReason.User))
        assertFalse(runner.state.value.isEnding)
        assertEquals(1, outbox.added.size)
    }

    @Test
    fun `an answer is safe when the person leaves right after the tap`() = bench { scope ->
        val runner = runner(scope)
        solve(runner)
        runner.answer(Grade.Good)
        runner.close()
        this.scope.runCurrent()
        assertEquals(Grade.Good, TrainingOutbox.attemptOf(outbox.added.single()).grade)
        assertEquals(1, checkNotNull(api.cached(TrainApi.session(DAILY))).data.resumeIndex)
    }

    @Test
    fun `a skipped card reaches the server when the person leaves right after the tap`() = bench { scope ->
        val runner = runner(scope)
        runner.skip()
        runner.close()
        this.scope.runCurrent()
        assertTrue(api.sent.any { it.path.endsWith("/skip") })
        assertEquals(1, checkNotNull(api.cached(TrainApi.session(DAILY))).data.resumeIndex)
    }

    @Test
    fun `a closed runner neither moves nor sounds`() = bench { scope ->
        val runner = runner(scope)
        runner.showSolution()
        runner.close()
        val before = cues.size to runner.state.value.phase
        this.scope.advanceTimeBy(20_000)
        this.scope.runCurrent()
        assertEquals(before, cues.size to runner.state.value.phase)
    }

    @Test
    fun `while it ends nothing can be played, and when that is broken off it goes on`() = bench { scope ->
        val runner = runner(scope)
        outbox.flushing = { awaitCancellation() }
        val ending = scope.launch { runner.end(EndReason.User) }
        this.scope.runCurrent()
        assertTrue(runner.state.value.isEnding)
        val before = runner.state.value.run
        runner.play(checkNotNull(UciMove.parse("c1b1")))
        assertEquals(before, runner.state.value.run)
        ending.cancel()
        this.scope.runCurrent()
        assertFalse(runner.state.value.isEnding)
        runner.play(checkNotNull(UciMove.parse("c1b1")))
        assertEquals(ExercisePhase.WRONG, runner.state.value.phase)
    }

    @Test
    fun `Counts as Hard is not said after a miss`() = bench { scope ->
        val runner = runner(scope)
        runner.hint()
        assertEquals("Hint used · counts as Hard", runner.state.value.hintNote)
        runner.play(checkNotNull(UciMove.parse("c1b1")))
        assertNull(runner.state.value.hintNote)
        runner.tryAgain()
        assertNull(runner.state.value.hintNote)
    }

    @Test
    fun `a milestone is told once, and only for an answer of this screen`() = bench { scope ->
        val runner = runner(scope)
        val news = listen(runner, scope)
        fun answer(id: String) = OutboxResult.Training(
            AttemptResults(results = listOf(AttemptResult(clientAttemptId = id, theme = ThemeProgress("fork", pct = 70, milestone = 70)))),
        )
        outbox.results.emit(answer("another"))
        this.scope.runCurrent()
        assertTrue(news.isEmpty())
        solve(runner)
        runner.grade(Grade.Good)
        repeat(2) { outbox.results.emit(answer(outbox.added.single().id)) }
        this.scope.runCurrent()
        assertEquals(listOf(RunnerNews.Reached("Milestone · recapture first 70%")), news.filterIsInstance<RunnerNews.Reached>())
    }

    // Opening lines

    @Test
    fun `a clean opening line suggests Good, one shown move Again`() = bench { scope ->
        val drill = OpeningDrill(
            slug = "italian",
            eco = "C50",
            name = "Italian Game",
            startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            userColor = Side.WHITE,
            plies = OpeningPlies(uci = listOf("e2e4", "e7e5", "g1f3", "b8c6", "f1c4")),
            ideas = List(5) { null },
            intro = "Aim at f7.",
        )
        val session = session(DAILY).let { s ->
            s.copy(kind = SessionKind.Openings, items = s.items.take(2).mapIndexed { i, it -> it.copy(kind = ItemKind.OpeningLine, cardRef = "o_test$i", opening = drill) })
        }
        val runner = OpeningsRunner(session, emptyList(), kit, scope)
        fun playLine() = listOf("e2e4", "g1f3", "f1c4").forEach {
            runner.play(checkNotNull(UciMove.parse(it)))
            this.scope.advanceTimeBy(3_000)
            this.scope.runCurrent()
        }
        assertEquals("Opening Lines · 1 of 2", runner.state.value.title)
        playLine()
        assertEquals("Line complete.", runner.state.value.status)
        assertEquals("GOOD", runner.state.value.run?.score?.suggested?.name)
        runner.grade(Grade.Good)
        this.scope.runCurrent()
        assertEquals(1, runner.state.value.index)
        runner.showMove()
        playLine()
        assertEquals("AGAIN", runner.state.value.run?.score?.suggested?.name)
        runner.grade(Grade.Again)
        this.scope.runCurrent()
        assertTrue(runner.state.value.isDone)
        assertEquals("Session done", runner.state.value.status)
        assertIs<RunnerExit.Summary>(runner.end(EndReason.Done))
    }
}
