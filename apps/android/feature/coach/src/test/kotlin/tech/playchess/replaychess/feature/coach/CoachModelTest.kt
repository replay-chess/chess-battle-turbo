package tech.playchess.replaychess.feature.coach

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CoachEvent
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachArrow
import tech.playchess.replaychess.core.data.model.CoachCheck
import tech.playchess.replaychess.core.data.model.CoachDone
import tech.playchess.replaychess.core.data.model.CoachFailure
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachKind
import tech.playchess.replaychess.core.data.model.CoachMeta
import tech.playchess.replaychess.core.data.model.CoachPhase
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.CoachRetraction
import tech.playchess.replaychess.core.data.model.CoachScope
import tech.playchess.replaychess.core.data.model.CoachWork
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.StreamedSentence
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.coach.CoachAnswer.State
import tech.playchess.replaychess.feature.coach.CoachModel.Notice
import tech.playchess.replaychess.feature.coach.CoachModel.Phase
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV9, RV10 and SY10: a conversation with the coach. */
@OptIn(ExperimentalCoroutinesApi::class)
class CoachModelTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val coach = FakeCoach()
    private var session = FakeSession.of()
    private val prefs = FakePrefs(Preferences(ai = AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION)))
    private val files = FakeFiles()
    private val analytics = FakeAnalytics()
    private val news = FakeNews()

    private fun TestScope.model(link: CoachLink = CoachLink(GAME, 36)) =
        CoachModel(link, api, coach, session, prefs, files, FakeClock { testScheduler.currentTime }, analytics, backgroundScope, news.news).also { settle() }

    private fun TestScope.settle() {
        runCurrent()
        Snapshot.sendApplyNotifications()
        runCurrent()
    }

    private fun CoachModel.type(text: String) {
        draft.setTextAndPlaceCursorAtEnd(text)
        send()
    }

    private val CoachModel.last get() = turns.last()
    private val CoachModel.lastState get() = turns.last().answer?.state

    private suspend fun FlowCollector<CoachEvent>.begin(replay: Boolean = false) =
        emit(CoachEvent.Started(CoachMeta("thread", "question", ANSWER, replay = replay)))

    private suspend fun FlowCollector<CoachEvent>.say(i: Int, text: String, san: String? = null, verified: Boolean = true) =
        emit(CoachEvent.Sentence(StreamedSentence(i, text, verified, listOfNotNull(san?.let { CoachCheck(it, "engine") }))))

    // Before the first question

    @Test
    fun `the conversation of the position is there`() = runTest {
        val model = model()
        assertEquals(Phase.Ready, model.phase)
        assertEquals(listOf("Why was 19.Qd2 a miss?", "What’s the plan here?"), model.turns.map { it.question })
        assertTrue(model.turns.all { it.answer?.state == State.Complete && it.answer.isVerified })
        assertEquals("After 18…Bg3 · vs tal_fan_77", CoachText.about(model.context))
        assertEquals("Position after 18…Bg3, White to move. Play a move to ask what if.", model.boardLabel)
        assertIs<BoardInput.Move>(model.board?.input)
        assertNull(model.explain)
    }

    @Test
    fun `nothing is loaded or asked before the person allowed it`() = runTest {
        prefs.update { Preferences() }
        val model = model(CoachLink(GAME, 36, question = "Why?"))
        assertEquals(Phase.NeedsPermission, model.phase)
        assertEquals(0, api.sent.size)
        model.askLinked()
        model.decline()
        settle()
        assertEquals(AiPermission.Declined, prefs.preferences.value.ai.permission)
        assertEquals(Phase.NeedsPermission, model.phase)
        assertTrue(coach.asked.isEmpty())
        model.allow()
        settle()
        assertTrue(prefs.preferences.value.ai.allowed)
        assertEquals(1, prefs.flushes)
        assertEquals(Phase.Ready, model.phase)
    }

    @Test
    fun `members only, and somebody who joins gets in`() = runTest {
        session = FakeSession.of("non-member")
        val model = model()
        assertIs<Phase.Locked>(model.phase)
        assertEquals(0, api.sent.size)
        session.state.value = FakeSession.of().state.value
        settle()
        assertEquals(Phase.Ready, model.phase)
    }

    @Test
    fun `a game without an analysis waits for it`() = runTest {
        val model = model(CoachLink(RUNNING))
        assertEquals(Phase.NotReady, model.phase)
        assertFalse(model.canAsk)
        val before = api.sent.size
        news.events.emit(UserEvent.AnalysisDone("another"))
        settle()
        assertEquals(before, api.sent.size)
        news.events.emit(UserEvent.AnalysisDone(RUNNING))
        settle()
        assertEquals(before + 1, api.sent.size)
    }

    @Test
    fun `loading can fail and work again`() = runTest {
        api.problem = FakeApi.NOT_FOUND
        assertEquals(Phase.Missing, model().phase)
        api.problem = FakeApi.OFFLINE
        val model = model()
        assertIs<Phase.Failed>(model.phase)
        api.problem = null
        model.tryAgain()
        settle()
        assertEquals(Phase.Ready, model.phase)
        // What is on the screen stays when the next try fails.
        api.problem = FakeApi.OFFLINE
        model.shown()
        settle()
        assertEquals(Phase.Ready, model.phase)
        api.problem = ApiError(ApiErrorCode.FORBIDDEN, status = 403, details = buildJsonObject { put("reason", JsonPrimitive("ai_permission_required")) })
        model.shown()
        settle()
        assertEquals(Phase.NeedsPermission, model.phase)
    }

    // An answer

    @Test
    fun `only checked sentences are shown, and those taken back go`() = runTest {
        val gates = List(4) { CompletableDeferred<Unit>() }
        coach.scripts += {
            begin()
            emit(CoachEvent.Working(CoachWork(CoachPhase.Engine, "Checking 19.Rxf5")))
            gates[0].await()
            say(0, "Take the bishop with Rxf5.", "Rxf5")
            emit(CoachEvent.Annotated(CoachAnnotation(listOf(CoachArrow("f1", "f5")), listOf("f5"), i = 0)))
            say(1, "It is won.")
            gates[1].await()
            emit(CoachEvent.Retracted(CoachRetraction(1)))
            gates[2].await()
            say(1, "Nothing defends it.")
            emit(CoachEvent.Quota(CoachQuota(remainingToday = 3, resetsAt = "2026-12-25T00:00:00.000Z")))
            emit(CoachEvent.Finished(CoachDone(verified = true, counted = true)))
        }
        val model = model()
        model.type("  Why   not\nRxf5? ")
        settle()
        assertEquals("Why not Rxf5?", model.last.question)
        assertEquals("", model.draft.text.toString())
        assertEquals(State.Thinking("Checking 19.Rxf5"), model.lastState)
        assertFalse(model.canAsk)
        gates[0].complete(Unit)
        settle()
        assertEquals(State.Writing, model.lastState)
        assertEquals("Take the bishop with Rxf5. It is won.", model.last.answer?.text)
        gates[1].complete(Unit)
        settle()
        assertEquals(State.Rechecking, model.lastState)
        assertEquals("Take the bishop with Rxf5.", model.last.answer?.text)
        gates[2].complete(Unit)
        settle()
        val answer = assertNotNull(model.last.answer)
        assertEquals(State.Complete, answer.state)
        assertTrue(answer.isVerified && !answer.isWorking && !answer.canRetry)
        assertEquals(3, model.quota?.remainingToday)
        assertTrue(model.canAsk)
        val question = coach.asked.single()
        assertEquals(Triple(CoachKind.Typed, CoachScope.Game, 36), Triple(question.kind, question.scope, question.ply))
        assertEquals("Why not Rxf5?", question.question)
        assertEquals(listOf("coach_question_asked"), analytics.names)

        assertNotNull(model.drawing(answer))
        model.toggleDrawing(model.last.id)
        assertEquals(1, model.board?.arrows?.size)
        model.toggleDrawing(model.last.id)
        assertEquals(0, model.board?.arrows?.size)
    }

    @Test
    fun `stop keeps what was checked`() = runTest {
        coach.scripts += {
            begin()
            say(0, "Rxf5 wins a piece.", "Rxf5")
            awaitCancellation()
        }
        val model = model()
        model.type("Why?")
        settle()
        model.stop()
        settle()
        assertTrue(model.isStopping)
        assertEquals(1, api.count("/$ANSWER/stop"))
        // The stream should end by itself; this one does not.
        advanceTimeBy(2_001)
        assertEquals(State.Stopped, model.lastState)
        assertEquals("Rxf5 wins a piece.", model.last.answer?.text)
        assertNull(model.active)
        assertFalse(model.isStopping)

        coach.scripts += {
            begin()
            say(0, "Another answer.")
            emit(CoachEvent.Finished(CoachDone(verified = true)))
        }
        model.retry(model.last.id)
        settle()
        assertEquals(listOf(ANSWER), coach.retried)
        assertEquals("Another answer.", model.last.answer?.text)
    }

    @Test
    fun `the engine's line stands in for an answer that could not be checked`() = runTest {
        coach.scripts += {
            begin()
            emit(CoachEvent.FellBack(CoachFallback(text = "The engine’s line is 19.Rxf5 (+2.7). The answer could not be checked.")))
            emit(CoachEvent.Finished(CoachDone()))
        }
        val model = model()
        model.ask(model.view!!.suggestions.first())
        settle()
        val state = assertIs<State.Fallback>(model.lastState)
        assertEquals("The engine’s line is 19.Rxf5 (+2.7)." to "The answer could not be checked.", CoachText.fallback(state.fallback.text))
        assertTrue(model.last.answer!!.canRetry)
        assertEquals(CoachKind.Chip, coach.asked.single().kind)
        assertNotNull(coach.asked.single().chipKey)

        coach.scripts += {
            begin()
            emit(CoachEvent.Failed(CoachFailure("upstream_error", retryable = false)))
        }
        model.type("Again?")
        settle()
        assertIs<State.Failed>(model.lastState)
        assertFalse(model.last.answer!!.canRetry)
    }

    @Test
    fun `an answer that broke off is read from the server`() = runTest {
        coach.scripts += {
            begin()
            say(0, "Rxf5 wins a piece.")
            throw ApiException(ApiError(ApiErrorCode.NETWORK))
        }
        val model = model()
        val gate = CompletableDeferred<Unit>()
        api.gate = gate
        model.type("Why?")
        settle()
        assertEquals(State.Failed(CoachText.CONNECTION_LOST), model.lastState)
        gate.complete(Unit)
        settle()
        assertEquals(State.Complete, model.lastState)
        assertEquals(4, model.last.answer?.sentences?.size)
    }

    @Test
    fun `a refused question goes back to the person`() = runTest {
        val model = model()
        val before = model.turns.size
        coach.scripts += { throw ApiException(ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 20)) }
        model.type("Why?")
        settle()
        assertEquals(before, model.turns.size)
        assertEquals("Why?", model.draft.text.toString())
        assertIs<Notice.Burst>(model.notice)
        assertFalse(model.canAsk)
        advanceTimeBy(20_001)
        model.unlock()
        assertNull(model.notice)
        assertTrue(model.canSend)

        coach.scripts += { throw ApiException(FakeApi.NOT_FOUND) }
        model.send()
        settle()
        assertEquals(Notice.Gone, model.notice)

        coach.scripts += { throw ApiException(FakeApi.NO_MEMBER) }
        val other = model()
        other.type("Why?")
        settle()
        assertIs<Phase.Locked>(other.phase)
    }

    @Test
    fun `the fair use limit pauses the questions until it resets`() = runTest {
        api.answers["/coach/context"] = { _, data ->
            data.with("quota" to data.jsonObject.getValue("quota").with("state" to JsonPrimitive("reached"), "scope" to JsonPrimitive("day")))
        }
        val model = model()
        assertTrue(model.isPaused)
        assertFalse(model.canAsk)
        api.answers.clear()
        // Midnight.
        advanceTimeBy(5 * 3_600_000L + 30 * 60_000L + 1)
        model.unlock()
        settle()
        assertTrue(model.canAsk)
    }

    @Test
    fun `the same question on another device is waited for`() = runTest {
        coach.scripts += { throw ApiException(ApiError(ApiErrorCode.IN_FLIGHT, status = 409, retryAfterSeconds = 2)) }
        coach.scripts += {
            begin(replay = true)
            say(0, "Here it is.")
            emit(CoachEvent.Finished(CoachDone(verified = true)))
        }
        val model = model()
        model.type("Why?")
        settle()
        assertEquals(Notice.InFlight, model.notice)
        advanceTimeBy(2_001)
        settle()
        assertNull(model.notice)
        assertEquals(1, coach.asked.map { it.clientId }.toSet().size)
        assertTrue(model.last.answer!!.isReplay)
    }

    // The board, the draft and the general conversation

    @Test
    fun `a move on the board asks what if`() = runTest {
        coach.scripts += {
            begin()
            emit(CoachEvent.Finished(CoachDone()))
        }
        val model = model()
        val move = assertNotNull(UciMove.parse("f1f5"))
        model.play(move)
        settle()
        assertEquals("What if Rxf5?", model.last.question)
        assertEquals("f1f5", coach.asked.single().whatIfUci)
        assertEquals(move, model.whatIf)
        assertEquals(1, model.board?.arrows?.size)
        model.backToPosition()
        assertNull(model.whatIf)
        model.illegal()
        assertEquals(Notice.IllegalMove, model.notice)
        advanceTimeBy(2_501)
        assertNull(model.notice)
    }

    @Test
    fun `the explanation is offered once`() = runTest {
        coach.scripts += {
            begin()
            emit(CoachEvent.Finished(CoachDone()))
        }
        val model = model(CoachLink(GAME, 36, explain = true))
        assertEquals("Why was 19.Qd2 a miss?", model.explain?.question)
        model.askExplanation()
        settle()
        assertEquals(CoachKind.Explain, coach.asked.single().kind)
        assertNull(model.explain)
    }

    @Test
    fun `an unsent question is there again`() = runTest {
        val model = model()
        model.draft.setTextAndPlaceCursorAtEnd("Is the endgame")
        settle()
        advanceTimeBy(301)
        settle()
        assertEquals("Is the endgame", files.files["coach-draft-$GAME"])
        assertEquals("Is the endgame", model().draft.text.toString())
        assertEquals("", model(CoachLink()).draft.text.toString())
    }

    @Test
    fun `in general it is about the last games`() = runTest {
        coach.scripts += {
            begin()
            emit(CoachEvent.Finished(CoachDone()))
        }
        val model = model(CoachLink(question = "What should I train?"))
        assertTrue(model.isGeneral)
        assertEquals("About your recent games", CoachText.about(model.context?.takeIf { it.game != null }))
        assertEquals(Phase.Ready, model.phase)
        model.askLinked()
        settle()
        val question = coach.asked.single()
        assertEquals(CoachScope.General, question.scope)
        assertNull(question.gameRef)
        assertNull(question.ply)
    }

    @Test
    fun `without an analysed game there is nothing to talk about`() = runTest {
        api.fixtures = Fixtures("empty")
        session = FakeSession.of("empty")
        val phase = model(CoachLink()).phase
        assertTrue(phase == Phase.NoGames || phase == Phase.NotReady, phase.toString())
    }

    @Test
    fun `older questions come when the person scrolls up`() = runTest {
        api.fixtures = Fixtures("heavy-user")
        session = FakeSession.of("heavy-user")
        val model = model(CoachLink())
        val before = model.turns.size
        assertTrue(model.hasOlder)
        model.loadOlder()
        assertTrue(model.turns.size > before)
        assertEquals(model.turns.size, model.turns.distinctBy { it.id }.size)
    }

    private companion object {
        const val GAME = "cmuiis3aktoq8d299j90i4r67"
        const val RUNNING = "cmxf814kvxykm9wdry95a7m5q"
        const val ANSWER = "cmanswer000000000000000001"
    }
}
