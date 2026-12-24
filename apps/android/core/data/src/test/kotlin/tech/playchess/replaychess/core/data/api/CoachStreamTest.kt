package tech.playchess.replaychess.core.data.api

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.http.OpenStream
import tech.playchess.replaychess.core.data.http.StreamSource
import tech.playchess.replaychess.core.data.model.CoachKind
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.noNetwork

@OptIn(ExperimentalCoroutinesApi::class)
class CoachStreamTest {
    private val question = CoachQuestion("3f2b8c1e-9d4a-4c6b-8f10-2a7e5d9c4b31", kind = CoachKind.Typed, question = "Why?")
    private val whole = listOf(
        ServerEvent("sentence", """{"i":0,"text":"Because.","verified":true,"checks":[]}"""),
        ServerEvent("from-the-future", "{}"),
        ServerEvent("sentence", "not json"),
        ServerEvent("done", "{}"),
        ServerEvent("sentence", """{"i":1,"text":"After the end","verified":true}"""),
    )

    private class Stream(private val frames: List<ServerEvent>, private val pause: Long = 0) : OpenStream {
        var closed = false
        override val events: Flow<ServerEvent> = flow {
            frames.forEach {
                delay(pause)
                emit(it)
            }
        }

        override fun close() {
            closed = true
        }
    }

    /** One entry per call of [open]. */
    private class Source(private vararg val calls: suspend () -> OpenStream) : StreamSource {
        val requests = mutableListOf<ApiRequest<*>>()

        override suspend fun open(request: ApiRequest<*>): OpenStream {
            requests += request
            return calls[requests.size - 1]()
        }
    }

    private suspend fun TestScope.names(source: Source): List<String> =
        CoachStream(source).ask(question).toList().map { it::class.simpleName.orEmpty() }

    @Test
    fun `an answer ends with done, and what is unknown is left out`() = runTest {
        val stream = Stream(whole)
        assertEquals(listOf("Sentence", "Finished"), names(Source({ stream })))
        assertTrue(stream.closed)
    }

    @Test
    fun `without headers the same question goes out again after 4 s, and the first answer wins`() = runTest {
        val slow = Stream(emptyList())
        val source = Source(
            {
                delay(6_000)
                slow
            },
            {
                delay(500)
                Stream(whole, pause = 1_000)
            },
        )
        assertEquals(listOf("Sentence", "Finished"), names(source))
        assertEquals(2, source.requests.size)
        assertEquals(source.requests[0], source.requests[1])
        assertTrue("The slower one was left open", slow.closed)
    }

    @Test
    fun `the loser stays open while the winner is read`() = runTest {
        var cancelledAt = -1L
        val source = Source(
            {
                try {
                    awaitCancellation()
                } finally {
                    cancelledAt = currentTime
                }
            },
            { Stream(whole, pause = 1_000) },
        )
        names(source)
        assertEquals(4_000L + 4 * 1_000, cancelledAt)
    }

    @Test
    fun `one more try 1 s after a broken line, but not after a refusal`() = runTest {
        assertEquals(listOf("Sentence", "Finished"), names(Source({ throw noNetwork() }, { Stream(whole) })))
        assertEquals(1_000L, currentTime)
        for (error in listOf(failure(402), failure(429), failure(409))) {
            val source = Source({ throw error })
            assertEquals(error.error, errorOf(source))
            assertEquals(1, source.requests.size)
        }
        val both = Source({ throw failure(503) }, { throw failure(502) })
        assertEquals(502, errorOf(both).status)
    }

    @Test
    fun `the error of one try does not count while the other one runs`() = runTest {
        val source = Source(
            {
                delay(4_500)
                throw noNetwork()
            },
            {
                delay(2_000)
                Stream(whole)
            },
        )
        assertEquals(listOf("Sentence", "Finished"), names(source))
    }

    @Test
    fun `an answer that breaks off is an error after its sentences`() = runTest {
        val seen = mutableListOf<CoachEvent>()
        val error = try {
            CoachStream(Source({ Stream(whole.take(1)) })).ask(question).collect { seen += it }
            null
        } catch (e: ApiException) {
            e.error
        }
        assertEquals(1, seen.size)
        assertEquals(ApiErrorCode.NETWORK, error?.code)
    }

    @Test
    fun `leaving closes the line`() = runTest {
        val stream = Stream(whole.take(1), pause = 10)
        val started = CompletableDeferred<Unit>()
        val reader = launch {
            CoachStream(Source({ stream })).ask(question).collect {
                started.complete(Unit)
                awaitCancellation()
            }
        }
        started.await()
        reader.cancel()
        reader.join()
        assertTrue(stream.closed)
    }

    private suspend fun errorOf(source: Source): ApiError = try {
        CoachStream(source).ask(question).toList()
        throw AssertionError("It did not fail")
    } catch (e: ApiException) {
        e.error
    }
}
