package tech.playchess.replaychess.core.engine

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.engine.EngineState
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The rules of 04 section 2.1, one by one, with an engine that behaves as badly as it is told to. */
@OptIn(ExperimentalCoroutinesApi::class)
class NativeEngineHostTest {
    /** Answers after [searchMillis], or [stopMillis] after a stop. It ignores the first [deafTo] stops. */
    private class FakeWorker(
        val startMillis: Long = 100,
        val startError: Throwable? = null,
        val searchMillis: Long = 50,
        val stopMillis: Long = 5,
        val deafTo: Int = 0,
        val hangs: Boolean = false,
    ) : EngineWorker {
        val calls = mutableListOf<String>()
        var stops = 0
        var isDiscarded = false
        private var stopped: CompletableDeferred<Unit>? = null

        override suspend fun start() {
            delay(startMillis)
            startError?.let { throw it }
        }

        override suspend fun newGame() {
            calls += "new game"
        }

        override suspend fun search(request: EngineRequest): List<EngineLine> {
            check(stopped == null) { "two searches at once" }
            calls += request.moves.joinToString(" ").ifEmpty { "start" }
            val stopped = CompletableDeferred<Unit>().also { stopped = it }
            if (hangs) awaitCancellation()
            val isStopped = withTimeoutOrNull(searchMillis) { stopped.await() } != null
            if (isStopped) delay(stopMillis)
            this.stopped = null
            return listOf(EngineLine("e2e4", mateIn = null, centipawns = 30, depth = if (isStopped) 3 else 20))
        }

        override fun stop() {
            stops++
            if (stops > deafTo) stopped?.complete(Unit)
        }

        override fun discard() {
            isDiscarded = true
        }
    }

    private class Fixture(scope: TestScope, vararg workers: FakeWorker) {
        private val ready = ArrayDeque(workers.toList())
        val made = mutableListOf<FakeWorker>()
        val host = NativeEngineHost(scope.backgroundScope) { ready.removeFirst().also { made += it } }
    }

    private fun request(vararg moves: String, millis: Int = EngineRequest.MAX_SEARCH_MILLIS, game: String = "") =
        EngineRequest(INITIAL_FEN, moves.toList(), timeLimitMillis = millis, game = game)

    private fun TestScope.fixture(vararg workers: FakeWorker) = Fixture(this, *workers)

    // Start

    @Test
    fun `a screen that holds the engine starts it`() = runTest {
        val fixture = fixture(FakeWorker())
        assertEquals(EngineState.Idle, fixture.host.state.value)
        fixture.host.hold()
        runCurrent()
        assertEquals(EngineState.Starting, fixture.host.state.value)
        advanceTimeBy(101)
        assertEquals(EngineState.Ready, fixture.host.state.value)
        assertEquals(20, fixture.host.search(request()).single().depth)
        assertEquals(1, fixture.made.size)
    }

    @Test
    fun `eight seconds to start, then failed, then again`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 9_000), FakeWorker())
        assertFailsWith<EngineException> { fixture.host.search(request()) }
        assertEquals(8_000, currentTime)
        assertEquals(EngineState.Failed, fixture.host.state.value)
        assertTrue(fixture.made[0].isDiscarded)
        delay(2_000)
        assertEquals(EngineState.Failed, fixture.host.state.value, "the late start changes nothing")

        fixture.host.newGame()
        assertEquals(EngineState.Ready, fixture.host.state.value)
        assertEquals(2, fixture.made.size)
    }

    @Test
    fun `an engine that cannot be loaded`() = runTest {
        val cause = UnsatisfiedLinkError("no library")
        val fixture = fixture(FakeWorker(startError = cause), FakeWorker())
        fixture.host.hold()
        advanceTimeBy(200)
        assertEquals(EngineState.Failed, fixture.host.state.value)
        assertEquals(1, fixture.host.search(request()).size, "the next search tries again")

        val broken = fixture(FakeWorker(startError = cause))
        assertEquals(cause.message, assertFailsWith<EngineException> { broken.host.search(request()) }.cause?.message)
    }

    // Time

    @Test
    fun `a search is stopped at its limit and gives the best so far`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 0, searchMillis = Long.MAX_VALUE))
        assertEquals(3, fixture.host.search(request()).single().depth)
        assertEquals(3_005, currentTime)
        fixture.host.search(request(millis = 300))
        assertEquals(3_310, currentTime)
        assertFalse(fixture.made.single().isDiscarded)
    }

    @Test
    fun `a stop is repeated until the engine hears it`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 0, searchMillis = Long.MAX_VALUE, deafTo = 10))
        fixture.host.search(request(millis = 100))
        assertEquals(11, fixture.made.single().stops)
        assertEquals(305, currentTime)
    }

    @Test
    fun `an engine that hangs is thrown away five seconds after the stop`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 0, hangs = true), FakeWorker())
        fixture.host.hold()
        assertFailsWith<EngineException> { fixture.host.search(request()) }
        assertEquals(8_000, currentTime)
        assertTrue(fixture.made[0].isDiscarded)
        assertEquals(20, fixture.host.search(request()).single().depth)
        assertEquals(2, fixture.made.size)
        assertEquals(EngineState.Ready, fixture.host.state.value)
    }

    // Stop and cancel

    @Test
    fun `stop ends the search early`() = runTest {
        val fixture = fixture(FakeWorker(searchMillis = Long.MAX_VALUE))
        fixture.host.stop()
        val early = async { fixture.host.search(request()) }
        delay(50)
        fixture.host.stop()
        assertEquals(3, early.await().single().depth, "also when the engine was still starting")
        assertEquals(125, currentTime, "the first stop came before the search had begun, the second one 20 ms later")
        val later = async { fixture.host.search(request()) }
        delay(500)
        fixture.host.stop()
        later.await()
        assertEquals(630, currentTime)
    }

    @Test
    fun `leaving stops the search and the next one waits for its end`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 0, searchMillis = 1_000, stopMillis = 40))
        val left = launch { fixture.host.search(request("e2e4")) }
        delay(200)
        val next = async { fixture.host.search(request("d2d4")) }
        runCurrent()
        assertEquals(listOf("e2e4"), fixture.made.single().calls)
        left.cancelAndJoin()
        assertEquals(240, currentTime)
        assertEquals(20, next.await().single().depth)
        assertEquals(listOf("e2e4", "d2d4"), fixture.made.single().calls)
    }

    @Test
    fun `leaving a search that hangs`() = runTest {
        val fixture = fixture(FakeWorker(startMillis = 0, hangs = true), FakeWorker(startMillis = 0))
        val left = launch { fixture.host.search(request()) }
        delay(100)
        left.cancel()
        assertEquals(1, fixture.host.search(request()).size)
        assertEquals(5_150, currentTime)
        assertTrue(fixture.made[0].isDiscarded)
    }

    // Games

    @Test
    fun `another game starts afresh`() = runTest {
        val fixture = fixture(FakeWorker())
        for ((game, move) in listOf("a" to "e2e4", "a" to "d2d4", "b" to "c2c4", "b" to "g1f3")) {
            fixture.host.search(request(move, game = game))
        }
        assertEquals(listOf("e2e4", "d2d4", "new game", "c2c4", "g1f3"), fixture.made.single().calls)
        fixture.host.newGame()
        fixture.host.search(request(game = "c"))
        assertEquals(listOf("new game", "start"), fixture.made.single().calls.takeLast(2), "not twice")
    }

    // Memory

    @Test
    fun `freed a minute after the last screen has left`() = runTest {
        val fixture = fixture(FakeWorker(), FakeWorker())
        val game = fixture.host.hold()
        val practice = fixture.host.hold()
        fixture.host.search(request())
        game.close()
        game.close()
        delay(100_000)
        assertFalse(fixture.made[0].isDiscarded, "one screen is still there")
        practice.close()
        delay(59_000)
        val again = fixture.host.hold()
        delay(100_000)
        assertFalse(fixture.made[0].isDiscarded, "a screen came back in time")
        again.close()
        delay(59_999)
        assertFalse(fixture.made[0].isDiscarded)
        delay(2)
        assertTrue(fixture.made[0].isDiscarded)
        assertEquals(EngineState.Idle, fixture.host.state.value)
        fixture.host.search(request())
        assertEquals(2, fixture.made.size)
    }

    @Test
    fun `a search without a screen keeps nothing`() = runTest {
        val fixture = fixture(FakeWorker())
        fixture.host.search(request())
        delay(30_000)
        fixture.host.search(request())
        delay(59_000)
        assertFalse(fixture.made.single().isDiscarded)
        delay(1_001)
        assertTrue(fixture.made.single().isDiscarded)
    }

    @Test
    fun `a screen that left at once starts nothing`() = runTest {
        val fixture = fixture()
        fixture.host.hold().close()
        delay(100_000)
        assertEquals(emptyList(), fixture.made)
    }
}
