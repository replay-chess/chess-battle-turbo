package tech.playchess.replaychess.feature.train

import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SessionState
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class SessionTest {
    private fun Bench.screen(start: SessionStart, saved: SavedStateHandle = SavedStateHandle()) =
        SessionViewModel(start, saved, kit, starter).also { scope.runCurrent() }

    // The starter

    @Test
    fun `a session is kept, so that the runner opens at once`() = bench {
        val session = assertNotNull(starter.start(NewSession.Daily()) { error(it) })
        assertEquals(session, api.cached(TrainApi.session(session.ref))?.data)
        assertEquals("plan", analytics.named("train_session_started").single()["source"])
        assertTrue(!starter.state.value.isBusy)
    }

    @Test
    fun `the same tap without an answer sends the same key, a new tap another one`() = bench {
        api.answer = { throw failure(ApiErrorCode.TIMEOUT) }
        val told = mutableListOf<String>()
        repeat(2) { assertNull(starter.start(NewSession.Daily()) { told += it }) }
        val (first, second) = api.sentTo("/api/train/sessions").map { it.idempotencyKey }
        assertEquals(first, second)
        api.answer = { null }
        assertNotNull(starter.start(NewSession.Daily()) { told += it })
        assertNotNull(starter.start(NewSession.Daily()) { told += it })
        assertNotEquals(first, api.sent.last().idempotencyKey)
        assertEquals(2, told.size)
    }

    @Test
    fun `too many starts wait, and an ended membership is not a toast`() = bench {
        api.answer = { throw failure(ApiErrorCode.RATE_LIMITED, retryAfter = 90, status = 429) }
        assertNull(starter.start(NewSession.Daily()) { error(it) })
        val pause = assertNotNull(starter.state.value.pause)
        assertEquals(90, pause.secondsLeft(clock.nowMillis()))
        assertNull(starter.start(NewSession.Daily()) { error(it) })
        assertEquals(1, api.sent.size)
        scope.testScheduler.advanceTimeBy(91_000)
        var isGone = false
        api.answer = { throw failure(ApiErrorCode.SUBSCRIPTION_REQUIRED, reason("expired"), status = 402) }
        assertNull(starter.start(NewSession.Daily(), onPaywall = { isGone = true }) { error(it) })
        assertTrue(isGone)
    }

    // The screen

    @Test
    fun `a link to a theme makes the puzzles, and an ended app does not make them again`() = bench {
        val saved = SavedStateHandle()
        val model = screen(SessionStart.Puzzles(theme = "fork", source = SessionSource.Hub), saved)
        assertIs<SessionStage.Puzzles>(model.stage.value)
        assertEquals(1, api.sentTo("/api/train/sessions").size)
        assertIs<SessionStage.Puzzles>(screen(SessionStart.Puzzles(theme = "fork", source = SessionSource.Hub), saved).stage.value)
        assertEquals(1, api.sentTo("/api/train/sessions").size)
    }

    @Test
    fun `offline the copy of the phone goes on where it was`() = bench {
        val first = screen(SessionStart.Resume(DAILY)).stage.value as SessionStage.Puzzles
        first.runner.skip()
        scope.runCurrent()
        api.savedAt = System.currentTimeMillis() - 3_600_000
        api.answer = { throw noNetwork }
        val again = screen(SessionStart.Resume(DAILY)).stage.value as SessionStage.Puzzles
        assertEquals(1, again.runner.state.value.run.index)
    }

    @Test
    fun `the copy of the phone wins while it is ahead, the server when the session is over`() = bench {
        api.keep(TrainApi.session(DAILY), session(DAILY).copy(resumeIndex = 4))
        api.savedAt = System.currentTimeMillis() - 3_600_000
        val ahead = screen(SessionStart.Resume(DAILY)).stage.value as SessionStage.Puzzles
        assertEquals(4, ahead.runner.state.value.run.index)
        val over = RcJson.encodeToJsonElement(TrainSession.serializer(), session(DAILY).copy(status = SessionState.Completed))
        api.answer = { if (it.path.endsWith(DAILY)) over else null }
        assertEquals(SessionStage.Finished(DAILY), screen(SessionStart.Resume(DAILY)).stage.value)
    }

    @Test
    fun `grades that still wait count`() = bench {
        val first = screen(SessionStart.Resume(DAILY)).stage.value as SessionStage.Puzzles
        first.runner.showSolution()
        scope.testScheduler.advanceTimeBy(20_000)
        first.runner.grade(Grade.Good)
        api.kept.clear()
        val again = screen(SessionStart.Resume(DAILY)).stage.value as SessionStage.Puzzles
        assertEquals(1, again.runner.state.value.run.index)
    }

    @Test
    fun `what can go wrong`() = bench {
        api.answer = { throw noNetwork }
        val model = screen(SessionStart.Daily())
        assertTrue(assertIs<SessionStage.Failed>(model.stage.value).failure.isOffline)
        api.answer = { throw failure(ApiErrorCode.SUBSCRIPTION_REQUIRED, reason("expired"), status = 402) }
        model.retry()
        scope.runCurrent()
        assertEquals(SessionStage.Paywall(PaywallReason.Expired), model.stage.value)
        api.answer = { throw failure(ApiErrorCode.NOT_FOUND, status = 404) }
        val gone = screen(SessionStart.Resume("cgone"))
        assertEquals("This Session Is Gone", assertIs<SessionStage.Problem>(gone.stage.value).problem.title)
    }

    @Test
    fun `without a theme nothing is made before the choice`() = bench {
        val model = screen(SessionStart.Puzzles(pickTheme = true, source = SessionSource.Hub))
        assertEquals(SessionStage.Choosing, model.stage.value)
        assertTrue(api.sentTo("/api/train/sessions").isEmpty())
        assertTrue(model.change(NewSession.Puzzles(SessionSource.Hub, "fork"), "No") { error(it) })
        assertIs<SessionStage.Puzzles>(model.stage.value)
    }

    @Test
    fun `another theme ends the runner of before`() = bench {
        val model = screen(SessionStart.Puzzles(theme = "fork", source = SessionSource.Hub))
        val old = assertIs<SessionStage.Puzzles>(model.stage.value).runner
        assertTrue(model.change(NewSession.Puzzles(SessionSource.Picker, "pin"), "No") { error(it) })
        val new = assertIs<SessionStage.Puzzles>(model.stage.value).runner
        scope.runCurrent()
        outbox.waiting.value = 1
        scope.runCurrent()
        assertEquals(false to true, old.state.value.hasUnsent to new.state.value.hasUnsent)
    }

    @Test
    fun `a membership that ended shows the card in place of a new theme`() = bench {
        val model = screen(SessionStart.Puzzles(theme = "fork", source = SessionSource.Hub))
        api.answer = { throw failure(ApiErrorCode.SUBSCRIPTION_REQUIRED, reason("expired"), status = 402) }
        assertTrue(model.change(NewSession.Puzzles(SessionSource.Picker, "pin"), "No") { error(it) })
        assertEquals(SessionStage.Paywall(PaywallReason.Expired), model.stage.value)
    }

    @Test
    fun `at most twenty cards in one session`() {
        val body = SessionStart.Cards(List(30) { "m_$it" }, SessionSource.SolveOne).newSession()
        assertEquals(20, assertIs<NewSession.Bank>(body).cardRefs?.size)
    }
}
