package tech.playchess.replaychess.core.realtime.fixture

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.fixture.FixtureFiles
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.arena.ArenaEvent
import tech.playchess.replaychess.core.realtime.arena.Arenas
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.core.realtime.connection.PhoneState
import tech.playchess.replaychess.core.realtime.connection.RealtimeConnection
import tech.playchess.replaychess.core.realtime.connection.SocketTokens
import tech.playchess.replaychess.core.realtime.game.GameSignal
import tech.playchess.replaychess.core.realtime.game.LiveGame
import tech.playchess.replaychess.core.realtime.game.LiveGames
import tech.playchess.replaychess.core.realtime.queue.OnlineQueue
import tech.playchess.replaychess.core.realtime.queue.QueueSearch
import tech.playchess.replaychess.core.realtime.queue.QueueSession
import tech.playchess.replaychess.core.realtime.queue.QueueSignal
import tech.playchess.replaychess.core.realtime.queue.QueueState
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import java.io.File

/** Plays every socket script of `packages/native-fixtures` with the real game, queue and arena. */
@OptIn(ExperimentalCoroutinesApi::class)
class ScriptServerTest {
    /** The app in a scenario, and a member who does what the script waits for. */
    private inner class Player(private val test: TestScope, name: String, byName: Boolean = false) : PhoneState {
        val script = scripts.single { it.name == name }
        val clock = FixtureClock(START) { test.testScheduler.currentTime }
        val missing = mutableListOf<String>()
        override val network = MutableStateFlow<Long?>(1)
        override val foreground = MutableStateFlow(true)

        val hub = RealtimeConnection(
            transport = ScriptServer(scripts, name.takeIf { byName }, clock, test.backgroundScope, missing::add),
            tokens = { SocketTokens.Answer.Token(SocketToken("fixture", START / 1000 + 3600)) },
            clock = clock,
            phone = this,
            account = MutableStateFlow("anna"),
            build = "test",
            scope = test.backgroundScope,
        )
        val here = HandledHere()
        val userEvents = UserEvents(hub, here)
        val arenas = Arenas(hub, clock, here)
        var queue: QueueSession? = null
        var game: LiveGame? = null
        val signals = mutableListOf<Any>()

        fun record(flow: Flow<Any>) {
            test.backgroundScope.launch { flow.collect { signals += it } }
        }

        init {
            record(userEvents.events)
            test.runCurrent()
        }

        fun open(ref: String): LiveGame {
            game?.close()
            return LiveGames(hub, clock).open(detail(ref)).also {
                game = it
                record(it.signals)
            }
        }

        fun play(until: Int = script.steps.size) {
            for (step in script.steps.take(until)) {
                if (step.`do` == "wait") act(step) else test.advanceTimeBy(step.afterMs)
                test.runCurrent()
            }
            assertEquals(emptyList<String>(), missing)
        }

        private fun act(step: SocketScript.Step) {
            val ref = step.payload.text("ref").orEmpty()
            val slug = step.payload.text("slug").orEmpty()
            when (step.command) {
                "game:join" -> open(ref)
                "study:ready" -> game!!.ready()
                "game:move" -> game!!.move(step.payload.text("uci")!!)
                "draw:offer" -> game!!.offerDraw()
                "draw:accept" -> game!!.answerDraw(accept = true)
                "rematch:accept" -> game!!.answerRematch(accept = true)
                "queue:join" -> {
                    val clock = ClockPreset.entries.single { it.key == step.payload.text("tc") }
                    queue = OnlineQueue(hub, this.clock, here).search(QueueSearch(clock), rating = 1184).also { record(it.signals) }
                }
                "tournament:watch" -> record(arenas.open(slug, myRef = null).events)
                "tournament:find_match" -> test.backgroundScope.launch { arenas.findMatch(slug) }
                else -> error("The test does not know ${step.command}")
            }
        }

        /** What the last event with this name said. */
        fun last(event: String): JsonObject = script.steps.last { it.event == event }.payload
    }

    /** Plies since the start of the whole game. */
    private val LiveGame.ply: Int get() = game.value.state.run { startPly + moves.split(' ').count(String::isNotEmpty) }

    private fun script(name: String, byName: Boolean = false, body: suspend TestScope.(Player) -> Unit) =
        runTest { body(Player(this, name, byName)) }

    @Test
    fun `there are scripts for every story`() {
        assertEquals(10, scripts.size)
        assertEquals(listOf("review-progress"), scripts.filter { it.startsByItself }.map { it.name })
        assertEquals(scripts.map { it.name }, SocketScript.of(files.scenario("screenshots")!!).map { it.name })
    }

    /** The whole game, through the commands and events of the real socket. */
    private fun game(name: String, body: suspend TestScope.(Player) -> Unit = {}) = script(name) { player ->
        player.play()
        val ended = player.last("game:ended")
        val state = player.game!!.game.value.state
        assertEquals(ended.text("method"), state.result?.method?.key)
        assertEquals(ended.number("ply"), state.result?.ply?.toLong())
        assertEquals(Side.ofWire(ended.text("winner").orEmpty()), state.result?.winner)
        assertNull(player.game!!.game.value.toast)
        body(player)
    }

    @Test
    fun `a friend game ends in checkmate and its review is written`() = game("friend-game-checkmate") { player ->
        assertTrue(player.signals.any { it is UserEvent.AnalysisDone })
        assertTrue(GameSignal.Ended in player.signals)
    }

    @Test
    fun `an online game is found and played`() = game("queue-match-found") { player ->
        assertEquals(QueueState.Matched, player.queue!!.model.value.state)
        assertTrue(player.signals.any { it is GameSignal.Rated })
        advanceTimeBy(5_000)
        runCurrent()
        assertTrue(QueueSignal.OpenGame(player.game!!.ref) in player.signals)
    }

    @Test
    fun `nobody wants to play`() = script("queue-no-opponent") { player ->
        player.play(until = 3)
        assertEquals(QueueState.Widened, player.queue!!.model.value.state)
        player.play()
    }

    @Test
    fun `the search ends after a minute`() = script("queue-no-opponent") { player ->
        player.play()
        assertEquals(QueueState.Timeout, player.queue!!.model.value.state)
        assertEquals(60_000L, player.clock.nowMillis() - START)
    }

    @Test
    fun `an opponent comes back`() = game("opponent-disconnects-returns")

    @Test
    fun `an opponent does not come back`() = game("opponent-abandons")

    @Test
    fun `a draw is agreed`() = game("draw-offer")

    @Test
    fun `a rematch starts a new game`() = script("rematch") { player ->
        player.play()
        val started = player.last("rematch:started").text("newRef")!!
        assertTrue(GameSignal.OpenGame(started) in player.signals)
        assertEquals(started, player.game!!.ref)
        assertEquals("e2e4 e7e5 g1f3 b8c6 f1c4 f8c5", player.game!!.game.value.state.moves)
    }

    @Test
    fun `an arena pairs, and the win counts`() = game("arena-pairing") { player ->
        val slug = "christmas-eve-arena"
        assertEquals(listOf(48, 49), player.signals.filterIsInstance<ArenaEvent.StandingsDelta>().map { it.version })
        assertEquals(PairingState.Idle, player.arenas.pairingNow(slug).state)
        val answer = player.hub.command("tournament:watch", json("slug" to slug))
        assertTrue("again after the story is over", answer is CommandResult.Ok)
    }

    @Test
    fun `the line above a game does not start the arena again`() = script("arena-pairing") { player ->
        val moves = player.script.steps.indexOfFirst { it.command == "game:move" }
        player.play(until = moves)
        val line = player.arenas.open("christmas-eve-arena", myRef = null, strip = true)
        runCurrent()
        assertEquals(9, line.live.value.liveGames)
        player.game!!.move(player.script.steps[moves].payload.text("uci")!!)
        advanceTimeBy(10)
        runCurrent()
        assertEquals(34, player.game!!.ply)
    }

    @Test
    fun `a review is written when its script is named`() = script("review-progress", byName = true) { player ->
        advanceTimeBy(20_000)
        runCurrent()
        val progress = player.signals.filterIsInstance<UserEvent.AnalysisProgress>()
        assertEquals(listOf(8, 16, 24, 32, 33), progress.map { it.gradedPlies })
        assertTrue(progress.all { it.j.length == it.gradedPlies - it.from })
        assertEquals(10, player.signals.filterIsInstance<UserEvent.BankDueChanged>().single().bankDue)
    }

    @Test
    fun `the clock stands still for a picture and runs in a story`() = script("live-middlegame") { player ->
        player.play()
        advanceTimeBy(5_000)
        assertEquals(START, player.clock.nowMillis())
        assertNotNull(player.game!!.game.value.state.clocks.run)
        player.open(scripts.single { it.name == "draw-offer" }.steps.first().payload.text("ref")!!)
        runCurrent()
        advanceTimeBy(5_000)
        assertEquals(START + 5_000, player.clock.nowMillis())
    }

    @Test
    fun `a reconnect starts the story again`() = script("draw-offer") { player ->
        player.play(until = 6)
        player.network.value = 2
        runCurrent()
        advanceTimeBy(1_000)
        assertEquals(RealtimeStatus.Live, player.hub.status.value)
        assertEquals(35, player.game!!.ply)
    }

    @Test
    fun `other commands are refused and written to the log`() = script("draw-offer") { player ->
        player.hub.hold(RealtimeHold.User)
        runCurrent()
        val answer = player.hub.command("game:resign", json("ref" to "c1"))
        assertEquals("internal", (answer as CommandResult.Failed).code)
        assertEquals(listOf("""No fixture: socket game:resign {"ref":"c1"}"""), player.missing)
        val ping = player.hub.command("clock:ping", json("c" to 5)) as CommandResult.Ok
        assertEquals(json("ok" to true, "c" to 5, "s" to START), ping.payload)
    }

    private companion object {
        const val START = 1_798_137_000_000L
        val folder = File(System.getProperty("rc.repo"), "packages/native-fixtures/scenarios")
        val files = FixtureFiles { path -> File(folder, path).takeIf(File::exists)?.readText() }
        val scripts = SocketScript.of(files.scenario("member-default")!!)

        fun detail(ref: String): GameDetail {
            val answer = RcJson.parseToJsonElement(File(folder, "member-default/GET_api_games_$ref.json").readText()) as JsonObject
            return RcJson.decodeFromJsonElement(answer.child("body")!!.child("data")!!)
        }
    }
}
