package tech.playchess.replaychess.feature.train

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Test
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.TrainToday
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.Attempt
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.SessionSummary
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import tech.playchess.replaychess.core.realtime.user.UserEvent
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class HubTest {
    private fun Bench.model() = HubViewModel(api, session, analytics, clock, starter, events)

    private fun Bench.loads() = api.sentTo("/api/train/today").size

    @Test
    fun `a new training day and a new batch bring a new plan, once`() = bench { scope ->
        val model = model()
        model.today.load()
        this.scope.runCurrent()
        val before = loads()
        model.tick()
        assertEquals(before, loads())
        clock.start = Instant.parse("2026-12-26T10:00:00Z").toEpochMilli()
        model.tick()
        assertEquals(before + 1, loads())
        assertEquals(1, analytics.named("train_hub_viewed").size)
        // As long as the screen is there it looks once a minute.
        scope.launch { model.watchTheClock() }
        this.scope.advanceTimeBy(125_000)
        assertTrue(loads() in before + 3..before + 5, "${loads()}")
    }

    @Test
    fun `the number of due cards follows at once`() = bench {
        val model = model()
        model.today.load()
        scope.runCurrent()
        sentEvents.emit(UserEvent.BankDueChanged(3))
        scope.runCurrent()
        assertEquals(3, model.today.state.value.value?.allTraining?.bank?.due)
    }

    @Test
    fun `a member without a time zone gets the one of the phone`() = bench {
        val zone = java.util.TimeZone.getDefault()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Asia/Kolkata"))
        try {
            val today = today().let { it.copy(prefs = it.prefs.copy(timeZone = "UTC")) }
            api.answer = { if (it.path == "/api/train/today") RcJson.encodeToJsonElement(TrainToday.serializer(), today) else null }
            val model = model()
            repeat(2) {
                model.today.load(fresh = true)
                scope.runCurrent()
            }
            val change = api.sent.single { it.method == HttpMethod.PATCH }
            assertTrue("Asia/Kolkata" in change.body.toString())
        } finally {
            java.util.TimeZone.setDefault(zone)
        }
    }

    @Test
    fun `the plan starts the daily session`() = bench {
        val model = model()
        model.today.load()
        assertNotNull(model.startPlan { error(it) })
        assertEquals(1, analytics.named("train_plan_started").size)
        assertNotNull(model.startOpenings { error(it) })
    }

    // The summary

    /** An answer that still waits on the phone. */
    private suspend fun Bench.leaveAnAnswer(ref: String = DAILY) {
        val item = session(ref).items.first()
        outbox.add(
            TrainingOutbox.entry(
                Attempt(
                    clientAttemptId = "waiting-${outbox.added.size}", sessionRef = ref, itemId = item.itemId, cardRef = item.cardRef,
                    puzzleId = item.puzzleId, kind = item.kind, solved = true, firstTry = true, hintsUsed = 0, wrongMovesUci = emptyList(),
                    solutionShown = false, timeMs = 1_000, grade = Grade.Good, suggestedGrade = Grade.Good, cardReps = item.cardReps,
                    reviewedAt = "2026-12-24T18:30:00.000Z",
                ),
            ),
        )
    }

    private fun Bench.summary(graded: Int = 3) =
        SummaryViewModel(AppRoute.SessionSummary(DAILY, gradedHere = graded), api, outbox, analytics, haptics)

    private fun Bench.looks() = api.sent.count { "include" to "summary" in it.query }

    @Test
    fun `the summary waits until the server has every answer`() = bench {
        val full = api.send(TrainApi.end(DAILY, EndReason.Done)).data
        var counted = 1
        api.answer = {
            if ("include" to "summary" in it.query) RcJson.encodeToJsonElement(SessionSummary.serializer(), full.copy(graded = counted)) else null
        }
        leaveAnAnswer()
        val model = summary()
        scope.runCurrent()
        assertEquals("Saving your results…", model.savingText.value)
        counted = 3
        outbox.delivered()
        scope.advanceTimeBy(1_100)
        scope.runCurrent()
        assertNull(model.savingText.value)
        assertEquals(3, model.summary.value.value?.graded)
        assertEquals(2, looks())
    }

    @Test
    fun `a slow connection is told, and the numbers follow when it is back`() = bench {
        val full = api.send(TrainApi.end(DAILY, EndReason.Done)).data
        api.keep(TrainApi.summary(DAILY), full.copy(graded = 2))
        leaveAnAnswer()
        api.answer = { throw noNetwork }
        val model = summary()
        scope.advanceTimeBy(6_000)
        scope.runCurrent()
        assertEquals("Some results are still syncing.", model.savingText.value)
        api.answer = { if ("include" to "summary" in it.query) RcJson.encodeToJsonElement(SessionSummary.serializer(), full.copy(graded = 3)) else null }
        outbox.delivered()
        scope.runCurrent()
        assertNull(model.savingText.value)
        assertEquals(3, model.summary.value.value?.graded)
    }

    @Test
    fun `skipped items and answers of other sessions are not results that still sync`() = bench {
        val full = api.send(TrainApi.end(DAILY, EndReason.Done)).data
        api.keep(TrainApi.summary(DAILY), full.copy(graded = 3))
        leaveAnAnswer(PUZZLES)
        val before = api.sent.size
        // What the runner has just kept is not asked for again.
        val kept = summary()
        scope.advanceTimeBy(10_000)
        scope.runCurrent()
        assertEquals(before, api.sent.size)
        assertNull(kept.savingText.value)
        assertEquals(full.title, kept.summary.value.value?.title)
        api.answer = { if ("include" to "summary" in it.query) RcJson.encodeToJsonElement(SessionSummary.serializer(), full.copy(graded = 3)) else null }
        val skipped = summary(graded = 5)
        scope.advanceTimeBy(10_000)
        scope.runCurrent()
        assertNull(skipped.savingText.value)
    }
}
