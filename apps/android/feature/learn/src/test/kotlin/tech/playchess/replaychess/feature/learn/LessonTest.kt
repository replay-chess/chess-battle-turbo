@file:OptIn(ExperimentalCoroutinesApi::class)

package tech.playchess.replaychess.feature.learn

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.chess.lesson.CheckpointOutcome
import tech.playchess.replaychess.core.chess.lesson.LessonPhase
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.LearnApi
import tech.playchess.replaychess.core.data.model.Lesson
import tech.playchess.replaychess.core.data.model.LessonIndex
import tech.playchess.replaychess.core.data.model.LessonSaved
import tech.playchess.replaychess.core.data.model.NextLesson
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.feature.learn.lesson.LessonFinish
import tech.playchess.replaychess.feature.learn.lesson.LessonMemory
import tech.playchess.replaychess.feature.learn.lesson.LessonViewModel
import tech.playchess.replaychess.feature.learn.lesson.LessonWords
import tech.playchess.replaychess.feature.learn.lesson.resumeOf
import tech.playchess.replaychess.feature.learn.lesson.script
import tech.playchess.replaychess.feature.learn.support.curly
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The narrated lesson: the Opera Game, with questions at 13.Rxd7, 16.Qb8+ and 17.Rd8#. */
class LessonTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val status = FakeStatus()
    private val analytics = FakeAnalytics()
    private val senses = FakeSenses()
    private val outbox = FakeOutbox()
    private val memories = FakeMemories()
    private var session = FakeSession.of("member-default")

    private fun TestScope.lesson(slug: String = "shirov-bishop-h3", source: LessonSource? = null) = LessonViewModel(
        slug, source, api, session, status, senses, senses, outbox, FakeClock { testScheduler.currentTime }, memories, analytics,
    )

    private val LessonViewModel.run get() = assertNotNull(state.value.run)

    /** Runs to the end; [answer] does what is needed at a question. */
    private fun TestScope.finish(model: LessonViewModel, answer: (LessonViewModel) -> Unit = LessonViewModel::playTheMove) {
        repeat(500) {
            runCurrent()
            val run = model.run
            when {
                run.isCompleted -> return
                run.isGuessing -> answer(model)
                else -> model.next()
            }
        }
        error("the lesson does not end")
    }

    private fun event(entry: OutboxEntry) = entry.payload.getValue("event").jsonObject.getValue("type").jsonPrimitive.content

    private val opera: Lesson = runBlocking { FakeApi().send(LearnApi.lesson("morphy-opera-game")).data.lesson }

    @Test
    fun `opening a lesson tells nobody`() = runTest {
        val model = lesson(WATCHES_FIRST)
        advanceUntilIdle()
        assertEquals("The Immortal Game", model.state.value.lesson?.title)
        assertEquals(LessonPhase.WATCH, model.run.phase)
        assertEquals(emptyList(), outbox.added)
        assertEquals(emptyMap(), memories.kept)
    }

    @Test
    fun `the lesson goes on with the next question after the last answer`() = runTest {
        val model = lesson("morphy-opera-game")
        advanceUntilIdle()
        assertEquals(30, model.run.ply)
        assertTrue(model.run.isGuessing)
        assertEquals(mapOf(25 to CheckpointOutcome.FIRST_TRY), model.run.results)
    }

    @Test
    fun `it plays by itself and stops at a question`() = runTest {
        val model = lesson(WATCHES_FIRST)
        advanceUntilIdle()
        val start = model.run.ply
        model.togglePlay()
        advanceTimeBy(1)
        assertTrue(model.run.isPlaying)
        advanceUntilIdle()
        assertTrue(model.run.isGuessing)
        assertEquals(start + 2, model.run.ply)
        assertEquals(2, senses.sounds.size)
        assertEquals("start", event(outbox.added.first()))
    }

    @Test
    fun `leaving the app stops the narration`() = runTest {
        val model = lesson(WATCHES_FIRST)
        advanceUntilIdle()
        model.togglePlay()
        advanceTimeBy(1)
        model.pause()
        val ply = model.run.ply
        advanceUntilIdle()
        assertFalse(model.run.isPlaying)
        assertEquals(ply, model.run.ply)
    }

    @Test
    fun `three moves on the first try are three stars, and the server's answer is on the last page`() = runTest {
        outbox.server = { entry ->
            if (event(entry) == "complete") {
                OutboxResult.Lesson("shirov-bishop-h3", entry.id.substringBefore(':'), LessonSaved(stars = 3, bestStars = 3, next = NextLesson("x", "Next")))
            } else {
                OutboxResult.Lesson("shirov-bishop-h3", entry.id.substringBefore(':'), LessonSaved())
            }
        }
        val model = lesson(source = LessonSource.Guide)
        advanceUntilIdle()
        finish(model)
        advanceUntilIdle()
        model.finish()
        advanceUntilIdle()
        val finish = assertNotNull(model.state.value.finish)
        assertEquals(3, finish.stars)
        assertEquals("Next", finish.saved?.next?.title)
        assertFalse(finish.isLastOfLegend)
        assertEquals("guide", outbox.added.first().payload["from"]?.jsonPrimitive?.content)
        assertEquals("complete", event(outbox.added.last()))
        assertEquals(outbox.added.size, outbox.added.map { it.id }.size)
        assertTrue(HapticCue.AnswerCorrect in senses.haptics)
        assertEquals(1, senses.haptics.count { it == HapticCue.Achievement })
    }

    @Test
    fun `without a connection the last page comes all the same`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        finish(model) { it.showMove() }
        model.finish()
        advanceUntilIdle()
        val finish = assertNotNull(model.state.value.finish)
        assertNull(finish.saved)
        assertEquals(1, finish.stars)

        // It comes back online while the page is open.
        outbox.server = { OutboxResult.Lesson("shirov-bishop-h3", it.id.substringBefore(':'), LessonSaved(stars = 1, bestStars = 1)) }
        outbox.flush(1)
        advanceUntilIdle()
        assertEquals(1, model.state.value.finish?.saved?.bestStars)
    }

    @Test
    fun `a replay is a new run and remembers the best result`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        finish(model)
        model.finish()
        advanceUntilIdle()
        val first = model.run.runId
        model.replay()
        advanceUntilIdle()
        assertNull(model.state.value.finish)
        assertFalse(first == model.run.runId)
        finish(model) { it.showMove() }
        model.finish()
        advanceUntilIdle()
        assertEquals("Best: 3 stars", model.state.value.finish?.bestLine)
    }

    @Test
    fun `a wrong move is said, a hint and the move are there`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        while (!model.run.isGuessing) model.next()
        val wrong = model.run.script.stepAt(model.run.ply + 1)!!.uci.let { it.substring(2, 4) + it.substring(0, 2) }
        model.move(wrong)
        model.hint()
        runCurrent()
        assertTrue(model.run.isHintShown)
        model.showMove()
        runCurrent()
        assertEquals(1, model.run.results.size)
        assertEquals(CheckpointOutcome.SHOWN, model.run.results.values.single())
    }

    @Test
    fun `a lesson that has changed starts again`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        model.next()
        advanceUntilIdle()
        val old = model.run.runId
        outbox.results.emit(OutboxResult.Refused(OutboxEntry.STREAM_LESSON, listOf("$old:1"), ApiError(ApiErrorCode.CONFLICT, status = 409)))
        advanceUntilIdle()
        assertFalse(model.run.runId == old)
        assertEquals(emptyMap(), memories.kept)
    }

    @Test
    fun `a finished run that the server refuses stays finished and promises nothing`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        finish(model)
        advanceUntilIdle()
        val run = model.run.runId
        // The refusal comes before "Finish Lesson" is tapped.
        outbox.results.emit(OutboxResult.Refused(OutboxEntry.STREAM_LESSON, listOf("$run:1"), ApiError(ApiErrorCode.CONFLICT, status = 409)))
        advanceUntilIdle()
        assertEquals(run, model.run.runId, "the stars are not taken away")
        model.finish()
        advanceUntilIdle()
        val finish = assertNotNull(model.state.value.finish)
        assertEquals(3, finish.stars)
        assertFalse(finish.isWaiting)
    }

    @Test
    fun `a refusal while the last page is open`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        finish(model)
        model.finish()
        advanceUntilIdle()
        assertEquals(true, model.state.value.finish?.isWaiting)
        val refusal = ApiError(ApiErrorCode.VALIDATION_FAILED, status = 400)
        outbox.results.emit(OutboxResult.Refused(OutboxEntry.STREAM_LESSON, listOf("${model.run.runId}:4"), refusal))
        advanceUntilIdle()
        assertEquals(false, model.state.value.finish?.isWaiting)
    }

    @Test
    fun `without a membership the page says so, and opens after joining`() = runTest {
        session = FakeSession.of("lapsed")
        api.problem = ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402)
        val model = lesson()
        advanceUntilIdle()
        assertEquals(402, model.state.value.error?.status)
        assertNull(model.state.value.run)

        api.problem = null
        session.state.value = FakeSession.state("member-default")
        advanceUntilIdle()
        assertNotNull(model.state.value.run)
        assertNull(model.state.value.error)
    }

    @Test
    fun `a lesson that is on the phone runs offline`() = runTest {
        api.keeps = true
        api.problem = FakeApi.OFFLINE
        val model = lesson()
        advanceUntilIdle()
        assertNotNull(model.state.value.run)
    }

    @Test
    fun `offline without a copy, then online`() = runTest {
        api.problem = FakeApi.OFFLINE
        status.online.value = false
        val model = lesson()
        advanceUntilIdle()
        assertEquals(ApiErrorCode.OFFLINE, model.state.value.error?.code)
        api.problem = null
        status.online.value = true
        advanceUntilIdle()
        assertNotNull(model.state.value.run)
    }

    // Resuming

    @Test
    fun `while a run waits on the phone, the phone knows more than the server`() {
        val script = opera.script()
        val memory = LessonMemory(script.contentVersion, lastPly = 31, results = mapOf(25 to "first_try", 31 to "shown"))
        val mine = assertNotNull(resumeOf(script, null, memory, isWaiting = true))
        assertEquals(31, mine.ply)
        assertEquals(CheckpointOutcome.SHOWN, mine.results[31])
        assertNull(resumeOf(script, null, memory, isWaiting = false), "the server knows of nothing")
        assertNull(resumeOf(script, null, memory.copy(contentVersion = 99), isWaiting = true), "the lesson is another one now")
    }

    @Test
    fun `the hints of an open question are not forgotten`() = runTest {
        val model = lesson()
        advanceUntilIdle()
        while (!model.run.isGuessing) model.next()
        model.hint()
        advanceUntilIdle()
        val person = (session.state.value as SessionState.SignedIn).me.user.ref
        assertEquals(1, memories.kept["$person/shirov-bishop-h3"]?.hinted?.size)

        val again = lesson()
        advanceUntilIdle()
        assertEquals(1, again.run.hintedPlies.size)
    }

    // Words

    @Test
    fun `the words around the lesson`() {
        assertEquals("Opera Game", LessonWords.short("The Opera Game"))
        assertEquals("Morphy · Paris 1858", LessonWords.game(opera))
        assertEquals("17.Rd8# · 1–0", LessonWords.ending(opera))
        assertEquals("Final position: Rd8 is checkmate.", LessonWords.finalBoard(opera))
        assertEquals("That’s it", "That's it".curly())
    }

    @Test
    fun `a step back to an answered question still says something`() {
        var run = LessonRun.start(opera.script(), "run", 0)
        while (!run.isGuessing) run = run.next(0)
        run = run.show(0).next(0)
        assertEquals(26, run.ply)
        assertTrue(LessonWords.coach(run, run.view).startsWith("Black takes back"))
        run = run.previous()
        assertEquals("", run.view.text, "the web shows nothing here")
        assertTrue(LessonWords.coach(run, run.view).startsWith("Correct: Rxd7"))
        assertTrue(LessonWords.coach(run.previous(), run.previous().view).startsWith("The rook joins the guard"))
    }

    @Test
    fun `the last page counts what was found`() {
        val all = LessonFinish(opera, mapOf(25 to CheckpointOutcome.FIRST_TRY, 31 to CheckpointOutcome.FIRST_TRY, 33 to CheckpointOutcome.FIRST_TRY))
        assertTrue(all.isPerfect)
        assertNull(all.bestLine)
        assertEquals("Legend lesson · Morphy", all.eyebrow)
        assertEquals("Legend lesson · Morphy · 2 of 5", all.copy(lesson = opera.copy(legendIndex = LessonIndex(2, 5))).eyebrow)
        val some = all.copy(results = mapOf(25 to CheckpointOutcome.FIRST_TRY, 31 to CheckpointOutcome.SHOWN, 33 to CheckpointOutcome.SHOWN), bestBefore = 3)
        assertEquals("Best: 3 stars", some.bestLine)
        assertTrue(some.sentence.startsWith("You found 1 of Morphy’s 3 moves"))
        assertFalse(some.isLastOfLegend, "not known before the server has answered")
        assertTrue(some.copy(saved = LessonSaved()).isLastOfLegend)
        assertEquals("Milestone · first legend lesson finished", some.copy(saved = LessonSaved(milestone = "first_lesson")).milestone)
    }
}

/** Two moves to watch before the first question. The other lesson asks at once. */
private const val WATCHES_FIRST = "anderssen-immortal-game"

private fun LessonViewModel.playTheMove() {
    val run = state.value.run!!
    move(run.script.stepAt(run.ply + 1)!!.uci)
}
