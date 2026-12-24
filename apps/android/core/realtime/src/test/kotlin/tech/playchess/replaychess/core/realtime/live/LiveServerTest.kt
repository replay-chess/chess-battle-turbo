package tech.playchess.replaychess.core.realtime.live

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.clock.MonotonicServerClock
import tech.playchess.replaychess.core.realtime.connection.PhoneState
import tech.playchess.replaychess.core.realtime.connection.RealtimeConnection
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.connection.SocketTokens
import tech.playchess.replaychess.core.realtime.game.GameSignal
import tech.playchess.replaychess.core.realtime.game.LiveGame
import tech.playchess.replaychess.core.realtime.game.LiveGames
import tech.playchess.replaychess.core.realtime.queue.OnlineQueue
import tech.playchess.replaychess.core.realtime.queue.QueueSearch
import tech.playchess.replaychess.core.realtime.queue.QueueSignal
import tech.playchess.replaychess.core.realtime.transport.OkHttpSocketTransport
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.user.Presence
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import java.io.File
import java.util.UUID
import kotlin.math.abs

/**
 * Against the real dev server with E2E members of `scripts/native/rig`. Only when asked for:
 *
 * `RC_RIG=<repository>/scripts/native/rig/rig ./gradlew :core:realtime:testDebugUnitTest --tests '*LiveServerTest' --rerun -i`
 */
class LiveServerTest {
    private val rig: String? = System.getenv("RC_RIG")

    @Before
    fun onlyWhenAskedFor() = assumeTrue("RC_RIG is not set", rig != null && File(rig).canExecute())

    /** One member with the app open. The session token lives for a minute, so every member gets a new one when needed. */
    private inner class Member(private val letter: String) : PhoneState, AutoCloseable {
        private val http = OkHttpClient()
        private var token = "" to 0L
        val greetings = Channel<JsonObject>(Channel.UNLIMITED)
        val clock = MonotonicServerClock({ System.nanoTime() / 1_000_000 }, System::currentTimeMillis)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
        override val network = MutableStateFlow<Long?>(1)
        override val foreground = MutableStateFlow(true)
        val hub = RealtimeConnection(
            transport = OkHttpSocketTransport(SOCKET),
            tokens = { SocketTokens.Answer.Token(RcJson.decodeFromJsonElement<SocketToken>(api("GET", "/api/socket-token"))) },
            clock = clock,
            phone = this,
            account = MutableStateFlow("anna"),
            build = "android-test(1)",
            scope = scope,
        )
        val here = HandledHere()
        val games = LiveGames(hub, clock)

        init {
            hub.listen(
                object : RealtimeHub.Listener {
                    override fun onEvent(name: String, payload: JsonObject) {
                        if (name == "session:hello") greetings.trySend(payload)
                    }
                },
            )
        }

        /** The `data` of an answer. No secret gets into the message of a failure. */
        suspend fun api(method: String, path: String, body: JsonObject? = null, site: String = SITE): JsonObject = withContext(Dispatchers.IO) {
            if (System.nanoTime() - token.second > TOKEN_LIFE || token.first.isEmpty()) {
                val process = ProcessBuilder(rig, "token", letter).redirectError(NOWHERE).start()
                val text = process.inputStream.bufferedReader().readText().trim()
                check(process.waitFor() == 0 && text.isNotEmpty()) { "The rig gave no token for $letter" }
                token = text to System.nanoTime()
            }
            val request = Request.Builder().url(site + path).header("Authorization", "Bearer ${token.first}")
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .method(method, body?.toString()?.toRequestBody("application/json".toMediaType()))
                .build()
            http.newCall(request).execute().use { response ->
                val answer = response.body.string()
                check(response.isSuccessful) { "$method $path answered ${response.code}: ${answer.take(200)}" }
                (RcJson.parseToJsonElement(answer) as JsonObject).child("data")!!
            }
        }

        suspend fun open(ref: String): LiveGame = games.open(RcJson.decodeFromJsonElement<GameDetail>(api("GET", "/api/games/$ref")))

        suspend fun awaitStatus(status: RealtimeStatus) = withTimeout(20_000) { hub.status.first { it == status } }

        override fun close() {
            scope.cancel()
            http.connectionPool.evictAll()
        }
    }

    /** An opponent of the rig. */
    private inner class Opponent(letter: String, vararg options: String) : AutoCloseable {
        private val said = File.createTempFile("rig", ".log")
        private val process = ProcessBuilder(listOf(rig, "opponent", letter, *options, "--linger", "0", "--wait", "60", "--max-min", "4"))
            .redirectErrorStream(true).redirectOutput(said).start()

        override fun close() {
            process.destroy()
            process.waitFor()
            said.readLines().forEach { report("  rig: $it") }
            said.delete()
        }
    }

    /** Plays the first legal moves until [moves] own ones are made. */
    private suspend fun LiveGame.play(moves: Int) {
        val me = game.value.side!!
        repeat(moves) {
            val state = withTimeout(60_000) {
                game.first { it.state.result != null || (it.state.turn == me && it.outbox == null && it.state.phase in PLAYING) }.state
            }
            if (state.result != null) return
            val before = state.moves
            move(Chess(state.fen).legalMoves().first { it.uci.length == 4 }.uci)
            withTimeout(10_000) { game.first { it.state.moves != before } }
        }
    }

    @Test
    fun `is greeted, asks and says goodbye`() = runBlocking {
        val member = Member("P")
        val other = Member("O")
        val hold = member.hub.hold(RealtimeHold.User)
        member.awaitStatus(RealtimeStatus.Live)
        val hello = withTimeout(5_000) { member.greetings.receive() }
        assertTrue(hello.text("bootId")!!.isNotEmpty())
        assertNotNull(hello.number("useq"))
        assertTrue("the clock follows the server", abs(member.clock.nowMillis() - hello.number("serverNow")!!) < 2_000)

        val sent = member.clock.deviceMillis()
        val ping = member.hub.command("clock:ping", json("c" to sent)) as CommandResult.Ok
        assertEquals(sent, ping.payload.number("c"))
        report("welcome read, clock offset ${member.clock.offsetMillis.value} ms, ping ${member.clock.deviceMillis() - sent} ms")
        assertTrue(member.hub.renewToken())

        watchPresence(member, other)

        hold.close()
        member.awaitStatus(RealtimeStatus.Idle)
        // The same phone comes back: nothing was lost meanwhile.
        member.hub.hold(RealtimeHold.User)
        member.awaitStatus(RealtimeStatus.Live)
        assertEquals(hello.text("bootId"), withTimeout(5_000) { member.greetings.receive() }.text("bootId"))
        report("connected again to the same server process")
        delay(300)
        member.close()
        other.close()
    }

    /** The other member is away, and then comes online. */
    private suspend fun watchPresence(member: Member, other: Member) = coroutineScope {
        val ref = other.api("GET", "/api/me").child("user")!!.text("ref")!!
        val username = other.api("GET", "/api/me/profile", site = PROFILES).text("username")!!
        val ticket = suspend { member.api("GET", "/api/players/$username/me", site = PROFILES).text("presenceTicket") }
        val target = json("userRef" to ref, "ticket" to ticket())
        val answer = member.hub.command("presence:watch", json("targets" to JsonArray(listOf(target)))) as CommandResult.Ok
        val states = answer.payload["states"] as JsonArray
        report("presence:watch answered with ${states.size} states")
        // A ticket the server does not like is left out without a reason.
        if (states.isEmpty()) return@coroutineScope
        val seen = Channel<Boolean?>(Channel.UNLIMITED)
        val watching = launch { Presence(member.hub).watch(ref, ticket).collect { seen.send(it?.online) } }
        assertEquals(null, withTimeout(5_000) { seen.receive() })
        val before = withTimeout(15_000) { seen.receive() }
        val hold = other.hub.hold(RealtimeHold.User)
        other.awaitStatus(RealtimeStatus.Live)
        if (before == false) assertEquals(true, withTimeout(15_000) { seen.receive() })
        report("the other member came online")
        watching.cancel()
        hold.close()
        other.awaitStatus(RealtimeStatus.Idle)
    }

    @Test
    fun `plays a friend game to a draw`() = runBlocking {
        val member = Member("N")
        val events = UserEvents(member.hub, member.here)
        val toast = async { events.toasts.first() }
        val accepted = async { events.of<UserEvent.ChallengeAccepted>().first() }
        member.awaitStatus(RealtimeStatus.Live)
        val body = json("startFrom" to "start", "tc" to "3+2", "color" to "white", "rated" to false)
        val code = member.api("POST", "/api/challenges", body).text("code")!!
        val opponent = Opponent("L", "--mode", "accept", "--code", code, "--think", "300")
        try {
            val ref = withTimeout(60_000) { accepted.await() }.gameRef
            report("challenge accepted, toast: ${withTimeout(1_000) { toast.await() }.action?.label}")
            val live = member.open(ref)
            val ended = async { live.signals.filterIsInstance<GameSignal.Ended>().first() }
            withTimeout(20_000) { live.game.first { it.joined && it.state.phase in PLAYING } }
            live.play(moves = 4)
            // The connection breaks, and the game goes on where it was.
            member.network.value = 2
            live.play(moves = 4)
            live.offerDraw()
            val result = withTimeout(30_000) { live.game.first { it.state.result != null }.state.result!! }
            withTimeout(5_000) { ended.await() }
            assertEquals(EndMethod.Agreement, result.method)
            // The server says so when the game is saved.
            withTimeout(20_000) { live.result.first { it != null } }
            val stored = member.api("GET", "/api/games/$ref").child("snapshot")!!.text("moves")
            assertEquals("the server has the same moves", stored, live.game.value.state.moves)
            report("game over: ${result.method.key} after ${result.ply} plies, one reconnect")
            live.close()
        } finally {
            opponent.close()
            member.close()
        }
    }

    /** Aborted before the first move: the ratings stay, so the two find each other again the next time. */
    @Test
    fun `finds an opponent online`() = runBlocking {
        val member = Member("N")
        val opponent = Opponent("L", "--mode", "queue", "--time", "30+0", "--think", "4000")
        try {
            delay(6_000)
            val session = OnlineQueue(member.hub, member.clock, member.here)
                .search(QueueSearch(ClockPreset.entries.single { it.key == "30+0" }, OnlineStart.Start), rating = 1200)
            val signal = withTimeout(65_000) { session.signals.first() }
            assertTrue("$signal ${session.model.value.state}", signal is QueueSignal.OpenGame)
            report("matched, rated: ${session.model.value.match?.event?.rated}")
            session.close()
            val live = member.open((signal as QueueSignal.OpenGame).ref)
            withTimeout(20_000) { live.game.first { it.joined && it.state.phase == GameTurnPhase.FirstMove } }
            live.abort()
            val result = withTimeout(20_000) { live.game.first { it.state.result != null }.state.result!! }
            assertEquals(EndMethod.Aborted, result.method)
            report("aborted after ${result.ply} plies")
            live.close()
        } finally {
            opponent.close()
            member.close()
        }
    }

    private fun report(text: String) = println("live: $text")

    private companion object {
        const val SITE = "https://replay-chess-dev-replaychess007-1069.vercel.app"

        /** `RC_SITE=http://localhost:3100` (`rig --local`) as long as the dev site has no profiles for the apps. */
        val PROFILES: String = System.getenv("RC_SITE") ?: SITE
        const val SOCKET = "wss://ws-dev.80-225-200-210.sslip.io"
        val NOWHERE = File("/dev/null")
        const val TOKEN_LIFE = 40_000_000_000L
        val PLAYING = setOf(GameTurnPhase.FirstMove, GameTurnPhase.Playing)
    }
}
