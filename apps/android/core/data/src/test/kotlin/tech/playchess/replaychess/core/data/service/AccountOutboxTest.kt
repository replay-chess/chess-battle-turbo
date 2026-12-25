package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.EndpointSamples
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.model.CheckpointResult
import tech.playchess.replaychess.core.data.model.DrillResult
import tech.playchess.replaychess.core.data.model.LessonEntryPoint
import tech.playchess.replaychess.core.data.model.LessonEvent
import tech.playchess.replaychess.core.data.model.ProgressEvent
import tech.playchess.replaychess.core.data.model.ProgressEventType
import tech.playchess.replaychess.core.data.model.ProgressUpdate
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.store.OutboxFile
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.application
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class AccountOutboxTest {
    private val auth = FakeAuth()
    private var later = 0
    private val results = mutableListOf<OutboxResult>()

    /** Failures of the next requests, first come first served. */
    private val failures = ArrayDeque<Exception>()
    private val api = FakeApi { request ->
        failures.removeFirstOrNull()?.let { throw it }
        when {
            request.path == ATTEMPTS -> json("""{"results":[${idsOf(request).joinToString { """{"clientAttemptId":"$it","status":"ok"}""" }}],"bankDue":4}""")
            request.path.endsWith("/progress") -> json("""{"status":"in_progress","lastPly":12}""")
            else -> json("""{"card":{"ref":"c1","due":"2026-12-25T00:00:00.000Z"}}""")
        }
    }
    private lateinit var file: DataFile

    @Before
    fun open() {
        file = DataFile(application)
    }

    @After
    fun close() = file.close()

    private fun TestScope.outbox(): AccountOutbox {
        val outbox = AccountOutbox(
            api, auth, OutboxFile(file), { later++ }, backgroundScope, StandardTestDispatcher(testScheduler),
            now = { NOW + currentTime },
        )
        backgroundScope.launch { outbox.results.collect { results += it } }
        runCurrent()
        return outbox
    }

    private fun attempt(number: Int, at: Long = NOW + number): OutboxEntry =
        TrainingOutbox.entry(EndpointSamples.attempt.copy(clientAttemptId = "A$number", reviewedAt = isoTime(at)))

    private fun idsOf(request: ApiRequest<*>): List<String> =
        request.body!!.jsonObject.getValue("attempts").jsonArray.map { it.jsonObject.getValue("clientAttemptId").jsonPrimitive.content }

    private val batches: List<List<String>> get() = api.sentTo(ATTEMPTS).map(::idsOf)

    @Test
    fun `a grade is sent at once, for its account, with its nulls`() = runTest {
        val outbox = outbox()
        outbox.add(attempt(1))
        runCurrent()
        assertEquals(listOf(listOf("A1")), batches)
        assertEquals(FakeAuth.ANNA, api.sent.single().account)
        val sent = api.sent.single().body!!.jsonObject.getValue("attempts").jsonArray.single().jsonObject
        assertEquals(JsonNull, sent["puzzleId"])
        assertFalse("stale" in sent)
        assertEquals(0, outbox.waiting.value)
        assertEquals(4, (results.single() as OutboxResult.Training).results.bankDue)
    }

    @Test
    fun `attempts wait in the order of their time, in batches of 50`() = runTest {
        val outbox = outbox()
        failures += List(4) { noNetwork() }
        (70 downTo 1).forEach { outbox.add(attempt(it)) }
        assertEquals(70, outbox.waiting.value)
        assertEquals((1..70).map { "a$it" }, outbox.entries(OutboxEntry.STREAM_TRAINING).map { it.id })
        failures.clear()
        assertTrue(outbox.flush())
        assertEquals(listOf(50, 20), batches.takeLast(2).map { it.size })
        assertEquals((1..70).map { "A$it" }, batches.takeLast(2).flatten())
    }

    @Test
    fun `a batch stays below 64 KB`() = runTest {
        val outbox = outbox()
        failures += List(4) { noNetwork() }
        val moves = List(400) { "e2e4" }
        repeat(40) { i ->
            outbox.add(TrainingOutbox.entry(EndpointSamples.attempt.copy(clientAttemptId = "B$i", wrongMovesUci = moves, reviewedAt = isoTime(NOW + i))))
        }
        failures.clear()
        assertTrue(outbox.flush())
        val sizes = api.sentTo(ATTEMPTS).map { it.body.toString().encodeToByteArray().size }
        assertTrue("$sizes", sizes.all { it <= 65_536 } && sizes.takeLast(2).all { it > 60_000 })
    }

    @Test
    fun `it survives a restart and an entry with the same id replaces the old one`() = runTest {
        failures += List(20) { noNetwork() }
        outbox().add(attempt(1))
        val restarted = outbox()
        assertEquals(1, restarted.waiting.value)
        restarted.add(attempt(1, at = NOW + 5))
        assertEquals(listOf(NOW + 5), restarted.entries(OutboxEntry.STREAM_TRAINING).map { it.at })
    }

    @Test
    fun `an entry that is replaced while the old one is on its way is sent again`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val plain = api.answer
        api.answer = {
            if (api.sent.size == 1) gate.await()
            plain(it)
        }
        val outbox = outbox()
        outbox.add(attempt(1))
        runCurrent()
        outbox.add(attempt(1, at = NOW + 5))
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf(listOf("A1"), listOf("A1")), batches)
        assertEquals(0, outbox.waiting.value)
    }

    @Test
    fun `only the newest 500 are kept`() = runTest {
        val queue = OutboxFile(file)
        (1..505).forEach { queue.put(FakeAuth.ANNA, attempt(it)) }
        assertEquals("a6" to 500, queue.rows(FakeAuth.ANNA).run { first().entry.id to size })
    }

    @Test
    fun `without a connection it tries after 1, 4 and 15 s, then asks the system`() = runTest {
        failures += List(4) { noNetwork() }
        val outbox = outbox()
        outbox.add(attempt(1))
        val times = mutableListOf<Long>()
        val plain = api.answer
        api.answer = {
            times += currentTime
            plain(it)
        }
        advanceTimeBy(60_000)
        assertEquals(listOf(0L, 1_000L, 5_000L, 20_000L), times)
        assertEquals(1, later)
        assertEquals(1, outbox.waiting.value)
        outbox.wake()
        runCurrent()
        assertEquals(0, outbox.waiting.value)
    }

    @Test
    fun `a flush ends the pause and gives up in time`() = runTest {
        failures += List(1) { noNetwork() }
        val outbox = outbox()
        outbox.add(attempt(1))
        advanceTimeBy(100)
        assertTrue(outbox.flush())
        assertEquals(100L, currentTime)
        api.answer = { kotlinx.coroutines.awaitCancellation() }
        outbox.add(attempt(2))
        assertFalse(outbox.flush(3_000))
        assertEquals(3_100L, currentTime)
    }

    @Test
    fun `402 stops and keeps, 401 gets one more try, 429 waits as asked`() = runTest {
        val outbox = outbox()
        failures += failure(402, "subscription_required")
        outbox.add(attempt(1))
        advanceTimeBy(60_000)
        assertEquals(1, api.sent.size)
        assertEquals(1, outbox.waiting.value)
        assertTrue(outbox.needsMembership)
        assertTrue(results.single() is OutboxResult.NeedsMembership)

        failures += listOf(failure(401), failure(401))
        outbox.wake()
        advanceTimeBy(1_999)
        advanceTimeBy(60_000)
        assertEquals(3, api.sent.size)
        assertEquals(1, outbox.waiting.value)

        failures += failure(429, "rate_limited", retryAfter = 40)
        val start = currentTime
        outbox.wake()
        advanceTimeBy(39_999)
        assertEquals(1, outbox.waiting.value)
        advanceTimeBy(2)
        assertEquals(0, outbox.waiting.value)
        assertEquals(40_001L, currentTime - start)
    }

    @Test
    fun `one bad entry does not hold up the others`() = runTest {
        val outbox = outbox()
        failures += List(4) { noNetwork() }
        (1..5).forEach { outbox.add(attempt(it)) }
        failures.clear()
        val plain = api.answer
        api.answer = { if ("A3" in idsOf(it)) throw failure(400, "validation_failed") else plain(it) }
        assertTrue(outbox.flush())
        assertEquals(listOf("a3"), results.filterIsInstance<OutboxResult.Refused>().single().ids)
        assertEquals(setOf("A1", "A2", "A4", "A5"), results.filterIsInstance<OutboxResult.Training>().flatMap { it.results.results }.map { it.clientAttemptId }.toSet())
    }

    @Test
    fun `an attempt older than two weeks says so`() = runTest {
        val outbox = outbox()
        outbox.add(attempt(1, at = NOW - 15L * 24 * 60 * 60 * 1_000))
        runCurrent()
        assertEquals(JsonPrimitive(true), api.sent.single().body!!.jsonObject.getValue("attempts").jsonArray.single().jsonObject["stale"])
    }

    @Test
    fun `events of a lesson wait for each other and go out by run`() = runTest {
        val outbox = outbox()
        fun event(run: String, event: LessonEvent) = LessonOutbox.entry("opera", run, event, NOW + event.seq, LessonEntryPoint.Legend)
        outbox.add(event("r1", LessonEvent.Start(1, resume = false, contentVersion = 1)))
        outbox.add(event("r1", LessonEvent.Position(2, ply = 10)))
        outbox.add(event("r1", LessonEvent.Position(3, ply = 20)))
        advanceTimeBy(3_999)
        assertTrue(api.sent.isEmpty())
        advanceTimeBy(2)
        val body = api.sent.single().body!!.jsonObject
        assertEquals(setOf("runId", "events", "from"), body.keys)
        assertEquals(listOf("1:start", "3:position"), (body["events"] as JsonArray).map { it.jsonObject.run { "${this["seq"]}:${this["type"]!!.jsonPrimitive.content}" } })
        assertEquals(12, (results.single() as OutboxResult.Lesson).saved.lastPly)

        outbox.add(event("r2", LessonEvent.Checkpoint(1, 33, CheckpointResult.AfterWrong)))
        outbox.add(event("r1", LessonEvent.Complete(4, 0, 0, 2, 1_000)))
        outbox.add(event("r2", LessonEvent.Position(2, 34)))
        runCurrent()
        assertEquals(listOf("r2", "r1"), api.sent.drop(1).map { it.body!!.jsonObject["runId"]!!.jsonPrimitive.content })
        assertEquals("/api/learn/lessons/opera/progress", api.sent.last().path)
    }

    @Test
    fun `a lesson that was edited loses only that run`() = runTest {
        val outbox = outbox()
        failures += noNetwork()
        (1..3).forEach { outbox.add(LessonOutbox.entry("opera", "r1", LessonEvent.Checkpoint(it, it, CheckpointResult.AfterWrong), NOW + it)) }
        outbox.add(attempt(9))
        failures.clear()
        failures += failure(409, "conflict", """{"reason":"content_version_mismatch"}""")
        assertTrue(outbox.flush())
        assertEquals(3, results.filterIsInstance<OutboxResult.Refused>().single().ids.size)
        assertEquals(1, results.filterIsInstance<OutboxResult.Training>().size)
    }

    @Test
    fun `a drill goes to its opening`() = runTest {
        val outbox = outbox()
        outbox.add(DrillOutbox.entry("ruy-lopez", DrillResult("d1", 1, 0, 45_000, isoTime(NOW))))
        runCurrent()
        assertEquals("/api/learn/openings/ruy-lopez/drill", api.sent.single().path)
        assertEquals(json("""{"clientAttemptId":"d1","mistakes":1,"hintsUsed":0,"timeMs":45000,"reviewedAt":"${isoTime(NOW)}"}"""), api.sent.single().body as JsonObject)
        assertEquals("ruy-lopez" to "d1", (results.single() as OutboxResult.Drill).run { openingSlug to clientAttemptId })
    }

    @Test
    fun `the walk through a review goes out in its order, and a review that is gone is dropped`() = runTest {
        val outbox = outbox()
        failures += noNetwork()
        val event = ProgressEvent(ProgressEventType.Attempt, ply = 32, at = isoTime(NOW), uci = "d1c1", correct = true)
        outbox.add(ReviewOutbox.progress("g1", "1", ProgressUpdate(0, listOf(event)), NOW))
        outbox.add(ReviewOutbox.progress("g1", "2", ProgressUpdate(1), NOW + 1))
        outbox.add(ReviewOutbox.finish("g1", NOW + 2))
        failures.clear()
        api.sent.clear()
        assertTrue(outbox.flush())
        assertEquals(
            listOf("/api/review/g1/progress", "/api/review/g1/progress", "/api/review/g1/complete"),
            api.sent.map { it.path },
        )
        assertEquals(
            json("""{"momentIndex":0,"events":[{"type":"attempt","ply":32,"at":"${isoTime(NOW)}","uci":"d1c1","correct":true}]}"""),
            api.sent.first().body as JsonObject,
        )
        assertTrue(results.isEmpty())

        failures += failure(404, "not_found")
        outbox.add(ReviewOutbox.finish("g2", NOW + 3))
        assertTrue(outbox.flush())
        assertEquals(listOf("review:g2:complete"), results.filterIsInstance<OutboxResult.Refused>().single().ids)
    }

    @Test
    fun `each account has its own queue`() = runTest {
        failures += List(100) { noNetwork() }
        val outbox = outbox()
        outbox.add(attempt(1))
        advanceTimeBy(30_000)
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        failures.clear()
        runCurrent()
        assertEquals(0, outbox.waiting.value)
        api.sent.clear()
        assertTrue(outbox.flush())
        assertTrue(api.sent.isEmpty())
        outbox.clear()
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        assertEquals(1, outbox.waiting.value)
        outbox.clear()
        assertEquals(0, outbox.waiting.value)
        auth.user.value = AuthUser.None
        outbox.add(attempt(2))
        assertTrue(outbox.flush())
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a job of the system waits until the account is known`() = runTest {
        OutboxFile(file).put(FakeAuth.ANNA, attempt(1))
        auth.user.value = AuthUser.Loading(FakeAuth.ANNA)
        val outbox = outbox()
        val done = async { outbox.flush(60_000) }
        advanceTimeBy(5_000)
        assertTrue(api.sent.isEmpty())
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        assertTrue(done.await())
        assertEquals(1, api.sent.size)

        auth.user.value = AuthUser.Loading(FakeAuth.ANNA)
        OutboxFile(file).put(FakeAuth.ANNA, attempt(2))
        assertFalse(outbox.flush(1_000))
    }

    @Test
    fun `in the background the system takes over`() = runTest {
        val outbox = outbox()
        outbox.handOver()
        assertEquals(0, later)
        failures += List(4) { noNetwork() }
        outbox.add(attempt(1))
        outbox.handOver()
        assertEquals(1, later)
    }

    private companion object {
        const val ATTEMPTS = "/api/train/attempts"
        const val NOW = 1_798_137_000_000L
    }
}
