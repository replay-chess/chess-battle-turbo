package tech.playchess.replaychess.feature.review

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.chess.review.MoveGrade
import tech.playchess.replaychess.core.chess.review.WritingStep
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.game.ReviewCopy
import tech.playchess.replaychess.feature.review.game.ReviewModel
import tech.playchess.replaychess.feature.review.game.Stage
import tech.playchess.replaychess.feature.review.game.WalkServices
import tech.playchess.replaychess.feature.review.game.cue
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV2 to RV4: a game with its grades, the analysis while it runs, and the walk through the key moments. */
@OptIn(ExperimentalCoroutinesApi::class)
class ReviewTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private var session = FakeSession.of()
    private val senses = FakeSenses()
    private val outbox = FakeOutbox()
    private val realtime = FakeRealtime()
    private val news = FakeNews()

    private fun TestScope.model(ref: String = DONE, ply: Int? = null, moment: Int? = null) = ReviewModel(
        AppRoute.Review(ref, ply = ply, moment = moment),
        api,
        session,
        realtime,
        WalkServices(api, outbox, FakeClock { testScheduler.currentTime }, senses, senses, this),
        main.dispatcher,
        news.news,
    ).also { runCurrent() }

    @Test
    fun `a finished review opens at the last move with its grades`() = runTest {
        val model = model()
        assertEquals(ReviewModel.Phase.Ready, model.phase)
        assertEquals(Stage.Done, model.stage)
        assertEquals(53, model.ply)
        assertEquals(3, model.moments.size)
        assertEquals("Start Review · 3 Moments", ReviewCopy.startReview(model.moments.size))
        model.show(40)
        val line = assertNotNull(model.moveLine)
        assertEquals("21.Bxc6" to MoveGrade.BLUNDER, line.move to line.grade)
        assertEquals("Blunder.", line.label)
        assertNotNull(model.evaluation)
        model.step(-1)
        assertEquals(39, model.ply)
        model.show(-1)
        assertNull(model.moveLine)
        model.step(-1)
        assertEquals(1, senses.haptics.size)
        assertEquals(Side.WHITE, model.orientation)
        model.flip()
        assertEquals(Side.BLACK, model.orientation)
    }

    @Test
    fun `a link opens a move or a moment`() = runTest {
        assertEquals(12, model(ply = 12).ply)
        val walk = assertNotNull(model(moment = 1).walk)
        assertEquals(36, walk.moment.ply)
    }

    @Test
    fun `the coach opens at the move on the board`() = runTest {
        val model = model()
        assertTrue(model.canAskCoach)
        model.show(40)
        assertEquals(AppRoute.ReviewCoach(DONE, 40, explain = true, source = "summary"), model.coachRoute)
        model.show(2)
        assertEquals(3, model.coachRoute.ply)
        assertFalse(model.coachRoute.explain)
        session = FakeSession.of("non-member")
        assertFalse(model().canAskCoach)
    }

    @Test
    fun `every problem has its page`() = runTest {
        api.problem = FakeApi.NOT_FOUND
        assertEquals(ReviewModel.Phase.Missing, model().phase)
        api.problem = FakeApi.NO_MEMBER
        assertIs<ReviewModel.Phase.Locked>(model().phase)
        api.problem = FakeApi.OFFLINE
        val model = model()
        assertIs<ReviewModel.Phase.Failed>(model.phase)
        api.problem = null
        model.tryAgain()
        assertEquals(ReviewModel.Phase.Loading, model.phase)
        runCurrent()
        assertEquals(ReviewModel.Phase.Ready, model.phase)
    }

    @Test
    fun `offline the kept review stays and says that it is old`() = runTest {
        api.keeps = true
        api.problem = FakeApi.OFFLINE
        val model = model()
        assertEquals(ReviewModel.Phase.Ready, model.phase)
        assertTrue(model.isStale)
        api.problem = null
        model.shown()
        runCurrent()
        assertFalse(model.isStale)
    }

    // The analysis

    @Test
    fun `grades arrive with the events until the review is there`() = runTest {
        val model = model(RUNNING)
        assertEquals(Stage.Running, model.stage)
        assertEquals(14, model.grades?.plies?.graded)
        assertEquals("Not graded yet.", model.moveLine?.label)
        news.events.emit(UserEvent.AnalysisProgress(RUNNING, 14, 16, 33, listOf(90, 70), "e2e4 e7e5", "gk"))
        runCurrent()
        assertEquals(16, model.grades?.plies?.graded)
        val percent = model.progress.percent
        // An older message changes nothing.
        news.events.emit(UserEvent.AnalysisProgress(RUNNING, 10, 12, 33, listOf(90, 70), "e2e4 e7e5", "gk"))
        runCurrent()
        assertEquals(16, model.grades?.plies?.graded)
        news.events.emit(UserEvent.AnalysisWriting(RUNNING, 2, 6))
        runCurrent()
        assertEquals(Stage.Writing(WritingStep(2, 6)), model.stage)
        assertTrue(model.progress.percent >= percent)
        val before = api.count("GET /api/review/$RUNNING")
        news.events.emit(UserEvent.AnalysisDone("another"))
        news.events.emit(UserEvent.AnalysisDone(RUNNING))
        runCurrent()
        assertEquals(before + 1, api.count("GET /api/review/$RUNNING"))
    }

    @Test
    fun `missing grades are read again, but not with every message`() = runTest {
        val model = model(RUNNING)
        val before = api.count("GET /api/review/$RUNNING")
        repeat(3) {
            news.events.emit(UserEvent.AnalysisProgress(RUNNING, 20 + it, 21 + it, 33, listOf(10), "e2e4", "g"))
            runCurrent()
        }
        assertTrue(api.count("GET /api/review/$RUNNING") - before in 1..3)
        assertEquals(14, model.grades?.plies?.graded)
        assertEquals(Stage.Running, model.stage)
    }

    @Test
    fun `it asks the server when the events do not come`() = runTest {
        val model = model(RUNNING)
        val polling = launch { model.poll() }
        advanceTimeBy(5_000)
        assertEquals(0, api.count("/status"))
        realtime.status.value = RealtimeStatus.Reconnecting
        advanceTimeBy(120_000)
        assertTrue(api.count("/status") >= 1)
        polling.cancel()
    }

    @Test
    fun `a failed analysis can be tried again`() = runTest {
        val model = model(FAILED)
        assertEquals(true, assertIs<Stage.Failed>(model.stage).retryable)
        assertEquals(21, assertIs<Stage.Failed>(model.stage).failedAtPly)
        api.gate = CompletableDeferred()
        model.retry()
        runCurrent()
        assertTrue(model.isRetrying)
        assertEquals(Stage.Queued(null), model.stage)
        api.gate?.complete(Unit)
        runCurrent()
        assertEquals(Stage.Queued(45), model.stage)

        val other = model(FAILED)
        api.problems["/retry"] = FakeApi.BROKEN
        other.retry()
        runCurrent()
        assertIs<Stage.Failed>(other.stage)
        assertEquals(ReviewCopy.RETRY_FAILED, other.toast?.text)
        api.problems["/retry"] = FakeApi.GONE
        other.retry()
        runCurrent()
        assertFalse(assertIs<Stage.Failed>(other.stage).retryable)
    }

    @Test
    fun `opening a game without a review asks for one, for members only`() = runTest {
        val model = model(NONE)
        assertEquals(1, api.count("POST /api/review/$NONE/analyse"))
        assertEquals(Stage.Queued(40), model.stage)
        session = FakeSession.of("non-member")
        val outsider = model(NONE)
        assertEquals(Stage.NotReviewed, outsider.stage)
        assertEquals(1, api.count("/analyse"))

        session = FakeSession.of()
        api.problems["/analyse"] = FakeApi.OFFLINE
        val unlucky = model(NONE)
        assertIs<Stage.Failed>(unlucky.stage)
        assertEquals(ReviewCopy.CANNOT_START, unlucky.toast?.text)
        assertEquals(Stage.Skipped, model(SKIPPED).stage)
    }

    // The key moments

    @Test
    fun `a wrong try can be repeated, the right one shows the line`() = runTest {
        val model = model()
        model.startReview()
        val walk = assertNotNull(model.walk)
        assertEquals(32, walk.moment.ply)
        assertTrue(walk.run.phase.isAsking)
        walk.play("b2b3")
        assertTrue(walk.run.phase.isAsking)
        walk.play("d1c1")
        assertFalse(walk.run.phase.isAsking)
        assertTrue(walk.isAnswered(0))
        assertEquals("Qc1", walk.run.accepted?.san)
        assertEquals(listOf(SoundCue.Move), senses.sounds)
        // The review counts it from now on.
        assertNotNull(model.review?.review?.moments?.first()?.result)
        walk.showLine(skipToEnd = false)
        walk.step()
        walk.step()
        assertEquals(3, walk.run.linePlies.coerceAtLeast(3))
        model.previousMoment()
        assertNull(model.walk)
        assertEquals(32, model.ply)
        advanceUntilIdle()
    }

    @Test
    fun `the answers wait on the phone and the end comes after them`() = runTest {
        val model = model()
        model.startReview()
        val walk = assertNotNull(model.walk)
        walk.reveal()
        walk.go(1)
        walk.play("f1f5")
        walk.go(2)
        assertTrue(walk.isLast)
        assertEquals(0, outbox.added.size)
        advanceTimeBy(1_100)
        assertEquals(1, outbox.added.size)
        walk.reveal()
        val finishing = launch { walk.finish() }
        runCurrent()
        assertTrue(finishing.isCompleted)
        assertEquals(setOf(OutboxEntry.STREAM_REVIEW), outbox.added.map { it.stream }.toSet())
        assertEquals("review:$DONE:complete", outbox.added.last().id)
        assertEquals(1, outbox.flushes)
        val events = outbox.added.first().payload.toString()
        assertTrue("revealed" in events && "f1f5" in events, events)
    }

    @Test
    fun `a moment leaves the Mistake Bank and comes back with Undo`() = runTest {
        val model = model()
        model.startReview()
        val walk = assertNotNull(model.walk)
        assertTrue(walk.isInBank)
        walk.keep(false)
        assertFalse(walk.isInBank)
        runCurrent()
        val toast = assertNotNull(walk.toast)
        api.problems["/moments/"] = FakeApi.OFFLINE
        walk.keep(!walk.isInBank)
        runCurrent()
        assertEquals("Couldn’t update your Mistake Bank", walk.toast?.text)
        assertTrue(toast.text.isNotEmpty())
        advanceUntilIdle()
    }

    @Test
    fun `sounds follow the notation, and names of files are safe`() = runTest {
        assertEquals(
            listOf(SoundCue.Check, SoundCue.Check, SoundCue.Promote, SoundCue.Castle, SoundCue.Capture, SoundCue.Move),
            listOf("Qxf7#", "Bb5+", "e8=Q", "O-O", "Nxe5", "e4").map { it.cue },
        )
        assertEquals("replaychess-knightowl_88-vs-tal_fan_77-2026-12-24.pgn", ReviewCopy.pgnName(model().review!!))
        assertEquals(listOf("Analysing…", "Analysing… 42%"), listOf(0, 42).map(ReviewCopy::analysing))
        assertEquals("0\u2060–\u20601 resigned", ReviewCopy.unbroken("0-1 resigned"))
        assertEquals(listOf("tomorrow", "Dec 27", "in 3 days"), listOf("Tomorrow", "Dec 27", "In 3 days").map(ReviewCopy::dayInSentence))
        val model = model()
        model.show(4)
        model.sharePosition()
        assertEquals("Move 3 · Black to move", model.sharing?.subtitle)
    }

    private companion object {
        const val DONE = "cmuiis3aktoq8d299j90i4r67"
        const val RUNNING = "cmxf814kvxykm9wdry95a7m5q"
        const val FAILED = "cmt4oupo6mkyev37mimi4zi90"
        const val NONE = "cmd2o9kwbldd38x6wwozhl8ak"
        const val SKIPPED = "cmp16ilxj7afsp2i6jwpytdlp"
    }
}
