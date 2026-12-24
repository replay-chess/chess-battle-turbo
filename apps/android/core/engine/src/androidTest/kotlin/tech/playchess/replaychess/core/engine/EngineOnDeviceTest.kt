package tech.playchess.replaychess.core.engine

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.chess.bot.BotPlayer
import tech.playchess.replaychess.core.chess.bot.Ladder
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.engine.EngineState
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import kotlin.system.measureTimeMillis

/** The real engine on a device: the same moves as on every platform, and the host around it. */
@RunWith(AndroidJUnit4::class)
class EngineOnDeviceTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val host = NativeEngineHost(scope, ::ChalWorker)

    @After
    fun leave() = scope.cancel()

    private fun search(fen: String, vararg moves: String, nodes: Long? = 20_000, lines: Int = 1, millis: Int = 3_000) =
        runBlocking { host.search(EngineRequest(fen, moves.toList(), nodes, millis, lines)) }

    @Test
    fun theEngineIsTheOneOfTheLadder() {
        EngineLibrary.load()
        Log.i(TAG, "${EngineLibrary.version()}, ${EngineLibrary.buildInfo()}")
        assertEquals(Ladder.native.engine, EngineLibrary.version())
    }

    @Test
    fun theBenchIsTheSameAsOnEveryPlatform() {
        EngineLibrary.load()
        var isRight = false
        val millis = measureTimeMillis { isRight = EngineLibrary.isBenchRight() }
        Log.i(TAG, "bench in $millis ms")
        assertTrue(isRight)
    }

    @Test
    fun theMoveGeneratorCountsRight() {
        EngineLibrary.load()
        val engine = EngineLibrary.create(1)
        try {
            assertEquals(197_281, EngineLibrary.perft(engine, INITIAL_FEN, 4))
            val kiwipete = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"
            assertEquals(97_862, EngineLibrary.perft(engine, kiwipete, 3))
        } finally {
            EngineLibrary.destroy(engine)
        }
    }

    @Test
    fun matesFromBothSides() {
        val mate = search("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1").single()
        assertEquals("d1d8" to 1, mate.uci to mate.mateIn)
        // Black has only king moves, and White mates after each.
        val lost = search("7k/8/5K2/8/8/8/8/6Q1 b - - 0 1").single()
        assertEquals(-1, lost.mateIn)
        assertEquals("mate on the board has no move", emptyList<Any>(), search(INITIAL_FEN, "f2f3", "e7e5", "g2g4", "d8h4"))
    }

    @Test
    fun severalLinesBestFirst() {
        val lines = search(INITIAL_FEN, "e2e4", "e7e5", lines = 4)
        assertEquals(4, lines.map { it.uci }.toSet().size)
        assertEquals(lines.map { it.centipawns }.sortedDescending(), lines.map { it.centipawns })
        runBlocking { host.newGame() }
        assertEquals("the same after a new game", lines, search(INITIAL_FEN, "e2e4", "e7e5", lines = 4))
        assertEquals("only one legal move", listOf("a1b1"), search("k7/8/8/8/8/8/6q1/K7 w - - 0 1", lines = 4).map { it.uci })
    }

    @Test
    fun aGameThatCannotBeRead() {
        assertThrows(EngineException::class.java) { search("no position") }
        assertThrows(EngineException::class.java) { search(INITIAL_FEN, "e2e5") }
        assertEquals("the host still works", 1, search(INITIAL_FEN).size)
    }

    @Test
    fun theTimeLimitHolds() {
        search(INITIAL_FEN)
        val millis = measureTimeMillis { assertTrue(search(INITIAL_FEN, nodes = null, millis = 300).single().depth > 4) }
        Log.i(TAG, "300 ms took $millis ms")
        assertTrue("$millis ms", millis in 200..1_500)
    }

    @Test
    fun stopAndCancelEndASearchAtOnce(): Unit = runBlocking {
        host.newGame()
        val stopped = async(Dispatchers.Default) { host.search(EngineRequest(INITIAL_FEN, emptyList())) }
        delay(200)
        val stopMillis = measureTimeMillis {
            host.stop()
            assertEquals(1, stopped.await().size)
        }
        val left = launch(Dispatchers.Default) { host.search(EngineRequest(INITIAL_FEN, emptyList())) }
        delay(200)
        val cancelMillis = measureTimeMillis { left.cancelAndJoin() }
        Log.i(TAG, "stop in $stopMillis ms, cancel in $cancelMillis ms")
        assertTrue("$stopMillis and $cancelMillis ms", stopMillis < 1_000 && cancelMillis < 1_000)
        assertEquals(1, host.search(EngineRequest(INITIAL_FEN, listOf("e2e4"), nodes = 1_000)).size)
    }

    @Test
    fun aHoldMakesTheEngineReady(): Unit = runBlocking {
        assertEquals(EngineState.Idle, host.state.value)
        val millis = measureTimeMillis {
            host.hold().use { withTimeout(8_000) { host.state.first { it == EngineState.Ready } } }
        }
        Log.i(TAG, "ready in $millis ms")
    }

    @Test
    fun everyRungPlaysAGame(): Unit = runBlocking {
        for (rung in Ladder.native.rows) {
            val player = BotPlayer(host, "device-test")
            var line = GameLine.start()
            var slowest = 0L
            while (line.end == null && line.size < PLIES) {
                slowest = maxOf(slowest, measureTimeMillis { line = checkNotNull(line.play(player.move(line, rung.elo))) { "not legal" } })
            }
            Log.i(TAG, "${rung.elo}: ${line.sans.joinToString(" ")} (slowest $slowest ms)")
            assertTrue(line.end != null || line.size == PLIES)
        }
    }

    private companion object {
        const val TAG = "EngineOnDevice"
        const val PLIES = 24
    }
}
