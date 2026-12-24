package tech.playchess.replaychess.core.realtime.queue

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.TestPhone
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number

/** What `useQueue.ts` does, and what a phone adds (`10` sections 4.2 and 4.6). */
@OptIn(ExperimentalCoroutinesApi::class)
class QueueSessionTest {
    private class Rig(private val test: TestScope, search: QueueSearch, reachable: Boolean = true) {
        val phone = TestPhone(test).also { it.server.isReachable = reachable }
        val server = phone.server
        val here = HandledHere()

        /** The answers to `queue:join`, one after the other. The last one stays. */
        val answers = mutableListOf<() -> JsonObject?>({ ticket() })
        val signals = mutableListOf<QueueSignal>()
        var joinedAt = 0L

        init {
            server.answer = { name, payload ->
                if (name == "queue:join") {
                    joinedAt = payload.number("since") ?: now
                    (if (answers.size > 1) answers.removeAt(0) else answers.single())()
                } else {
                    json("ok" to true)
                }
            }
        }

        val session = OnlineQueue(phone.connection, phone.clock, here).search(search, rating = 1500, position = "cposition")
        val model: QueueModel get() = session.model.value
        val now: Long get() = phone.clock.deviceMillis() + TestPhone.SERVER_AHEAD
        val joins: List<JsonObject> get() = server.commandsNamed("queue:join")

        init {
            test.backgroundScope.launch { session.signals.collect { signals += it } }
            test.runCurrent()
        }

        fun ticket(preview: Boolean = true) = json(
            "ok" to true, "poolKey" to "p", "pool" to "blitz", "preset" to "5+3", "joinedAt" to joinedAt, "serverNow" to now,
            "rating" to json("value" to 1184, "provisional" to true),
            "range" to json("min" to 1084, "max" to 1284, "plusMinus" to 100),
            "widenAt" to joinedAt + 20_000, "timeoutAt" to joinedAt + 60_000, "studySeconds" to 30,
            "preview" to if (preview) json("slug" to "opera", "name" to "Opera", "sideToMove" to "w", "fen" to "8/8/8/8/8/8/8/8 w - - 0 1") else null,
        )

        fun refusal(code: String, vararg fields: Pair<String, Any?>) = json("ok" to false, "code" to code, *fields)

        fun match(ref: String = "cgame1") = emit(
            "queue:matched",
            json(
                "gameRef" to ref, "you" to "b", "opponent" to json("ref" to "c1", "displayName" to "martin_k", "rating" to 1207),
                "preset" to "5+3", "rated" to true, "startsAt" to now + 3_000, "serverNow" to now,
            ),
        )

        fun emit(name: String, payload: JsonObject = json()) {
            server.emit(name, payload)
            test.runCurrent()
        }

        fun act(action: QueueSession.() -> Unit) {
            session.action()
            test.runCurrent()
        }

        /** Time passes and the server pings. */
        fun pass(millis: Long) {
            var left = millis
            while (left > 0) {
                val step = minOf(left, 5_000)
                test.advanceTimeBy(step)
                test.runCurrent()
                if (!server.link.isClosed) server.ping()
                test.runCurrent()
                left -= step
            }
        }
    }

    private val search = QueueSearch(ClockPreset.Blitz5Plus3)

    private fun rig(search: QueueSearch = this.search, body: suspend TestScope.(Rig) -> Unit) = runTest { body(Rig(this, search)) }

    @Test
    fun `joins and searches`() = rig { rig ->
        assertEquals(listOf(json("tc" to "5+3", "position" to "legend", "color" to "random")), rig.joins)
        assertEquals(QueueState.Searching, rig.model.state)
        assertTrue(rig.here.hasQueue)
        rig.pass(7_000)
        assertEquals(7_000L, rig.model.join?.elapsed(rig.phone.clock.nowMillis()))
        rig.emit("queue:status", json("widened" to true, "range" to json("min" to 984, "max" to 1384, "plusMinus" to 200), "merged" to true))
        assertEquals(QueueState.Widened, rig.model.state)
        assertEquals(QueueModel.Widened(QueueRange(984, 1384, 200), merged = true), rig.model.widened)
        rig.emit("queue:held", json("reason" to "recent_opponent", "until" to rig.now + 21_500))
        assertEquals(22, rig.model.held?.seconds)
        rig.pass(10_000)
        assertEquals(12, rig.model.heldSeconds(rig.phone.clock.nowMillis()))
    }

    @Test
    fun `spells the wishes like the server`() = rig(QueueSearch(ClockPreset.Bullet1, OnlineStart.Start, ColorChoice.Black)) { rig ->
        assertEquals(listOf(json("tc" to "1+0", "position" to "start", "color" to "b")), rig.joins)
    }

    @Test
    fun `the wait goes on after a reconnect`() = rig { rig ->
        val began = rig.joinedAt
        rig.pass(10_000)
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(2, rig.joins.size)
        assertEquals(began, rig.joins.last().number("since"))
        assertEquals(began, rig.model.join?.ticket?.joinedAt)
        assertEquals(QueueState.Searching, rig.model.state)
    }

    @Test
    fun `never joins twice within two seconds`() = rig { rig ->
        advanceTimeBy(500)
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(1, rig.joins.size)
        advanceTimeBy(1_499)
        runCurrent()
        assertEquals(1, rig.joins.size)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(2, rig.joins.size)
    }

    @Test
    fun `waits silently when it was too fast`() = runTest {
        val rig = Rig(this, search, reachable = false)
        rig.answers.add(0) { rig.refusal("rate_limited", "retryAfterMs" to 1_200) }
        rig.server.isReachable = true
        advanceTimeBy(751)
        runCurrent()
        assertEquals(QueueState.Initializing, rig.model.state)
        advanceTimeBy(1_999)
        runCurrent()
        assertEquals(QueueState.Searching, rig.model.state)
        assertEquals(2, rig.joins.size)
    }

    @Test
    fun `says how long a punishment lasts`() = rig { rig ->
        rig.answers.add(0) { rig.refusal("rate_limited", "retryAfterMs" to 272_000) }
        rig.pass(3_000)
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(QueueErrorKind.RateLimited, rig.model.error?.kind)
        assertEquals(rig.now + 272_000, rig.model.error?.retryAt)
    }

    @Test
    fun `tries a new token once`() = runTest {
        val rig = Rig(this, search, reachable = false)
        rig.answers.add(0) { rig.refusal("not_allowed") }
        rig.server.isReachable = true
        advanceTimeBy(751)
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("session:refresh_token").size)
        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(QueueState.Searching, rig.model.state)

        rig.answers.add(0) { rig.refusal("not_allowed") }
        rig.pass(2_000)
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(QueueErrorKind.Default, rig.model.error?.kind)
        assertEquals(1, rig.server.commandsNamed("session:refresh_token").size)
    }

    @Test
    fun `waits for a server that restarts`() = runTest {
        val rig = Rig(this, search, reachable = false)
        rig.answers.add(0) { rig.refusal("draining") }
        rig.server.isReachable = true
        advanceTimeBy(751)
        runCurrent()
        assertTrue(rig.model.restarting)
        advanceTimeBy(3_000)
        runCurrent()
        assertFalse(rig.model.restarting)
        assertEquals(QueueState.Searching, rig.model.state)
        rig.emit("server:restarting", json("restartAt" to rig.now + 5_000))
        assertTrue(rig.model.restarting)
    }

    @Test
    fun `an own game that is running comes first`() = rig { rig ->
        rig.emit("game:error", json("ref" to "cgame7", "code" to "already_in_game"))
        assertEquals(QueueError(QueueErrorKind.InGame, QueueErrorCode.AlreadyInGame, gameRef = "cgame7"), rig.model.error)
        assertTrue(rig.signals.isEmpty())
    }

    @Test
    fun `leaves for the paywall without a membership`() = rig { rig ->
        rig.pass(3_000)
        rig.answers.add(0) { rig.refusal("not_member") }
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(listOf<QueueSignal>(QueueSignal.NotMember), rig.signals)
    }

    @Test
    fun `opens the game one second after the countdown, once`() = rig { rig ->
        rig.pass(6_000)
        rig.match()
        assertEquals(QueueState.Matched, rig.model.state)
        assertEquals(3_000L, rig.model.match?.remaining(rig.phone.clock.nowMillis()))
        rig.match()
        advanceTimeBy(3_999)
        assertTrue(rig.signals.isEmpty())
        advanceTimeBy(2)
        runCurrent()
        assertEquals(listOf<QueueSignal>(QueueSignal.OpenGame("cgame1")), rig.signals)
        rig.act { goToBoard() }
        assertEquals(1, rig.signals.size)

        rig.act { close() }
        assertTrue(rig.server.commandsNamed("queue:leave").isEmpty())
        advanceTimeBy(4_999)
        assertEquals("the game takes over the connection", RealtimeStatus.Live, rig.phone.connection.status.value)
        advanceTimeBy(2)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
        assertFalse(rig.here.hasQueue)
    }

    @Test
    fun `goes to the board early`() = rig { rig ->
        rig.match()
        rig.act { goToBoard() }
        assertEquals(listOf<QueueSignal>(QueueSignal.OpenGame("cgame1")), rig.signals)
        advanceTimeBy(10_000)
        assertEquals(1, rig.signals.size)
    }

    @Test
    fun `cancel leaves the queue`() = rig { rig ->
        rig.act { cancel() }
        assertEquals(QueueState.Cancelling, rig.model.state)
        assertEquals(1, rig.server.commandsNamed("queue:leave").size)
        assertEquals(listOf<QueueSignal>(QueueSignal.Left), rig.signals)
    }

    @Test
    fun `a match that comes while leaving is played`() = rig { rig ->
        val answer = rig.server.answer
        rig.server.answer = { name, payload -> if (name == "queue:leave") null else answer(name, payload) }
        rig.act { cancel() }
        rig.match()
        assertEquals(QueueState.Matched, rig.model.state)
        advanceTimeBy(5_000)
        assertEquals(listOf<QueueSignal>(QueueSignal.OpenGame("cgame1")), rig.signals)
    }

    @Test
    fun `a closed screen leaves the queue`() = rig { rig ->
        rig.act { close() }
        assertEquals(1, rig.server.commandsNamed("queue:leave").size)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
        assertFalse(rig.here.hasQueue)
    }

    @Test
    fun `tries again from the start after a timeout`() = rig { rig ->
        rig.pass(60_000)
        rig.emit("queue:timeout", json("searchedMs" to 60_000, "poolKey" to "p"))
        assertEquals(QueueState.Timeout, rig.model.state)
        assertEquals("Searched for 1:00", QueueCopy.timeoutEyebrow(rig.model.searchedMillis!!))
        rig.act { retry() }
        assertEquals(QueueState.Searching, rig.model.state)
        assertNull(rig.joins.last()["since"])
    }

    @Test
    fun `offers a bot in the position of the search`() = rig(search.copy(color = ColorChoice.White)) { rig ->
        rig.emit("queue:timeout", json("searchedMs" to 60_000))
        rig.act { playBot() }
        rig.act { playBot() }
        val game = (rig.signals.single() as QueueSignal.CreateBotGame).game
        assertEquals(GameStart.Position("opera"), game.start)
        assertEquals(1200, game.botElo)
        assertEquals(NewGameColor.White, game.color)

        rig.act { botGameFailed("429:rate_limited", retryAt = rig.now + 60_000) }
        assertEquals(QueueErrorKind.BotFailed, rig.model.error?.kind)
        rig.act { retry() }
        assertEquals(QueueState.Creating, rig.model.state)
        assertEquals(2, rig.signals.size)
    }

    @Test
    fun `the match of another device is not ours`() = rig { rig ->
        rig.emit("queue:moved")
        assertEquals(QueueErrorKind.Moved, rig.model.error?.kind)
        assertFalse("the app says that the match is elsewhere", rig.here.hasQueue)
        rig.match()
        assertEquals(QueueState.Error, rig.model.state)
        rig.pass(3_000)
        rig.act { retry() }
        assertEquals(QueueState.Searching, rig.model.state)
        assertTrue(rig.here.hasQueue)
    }

    @Test
    fun `gives up after ten seconds without a connection`() = runTest {
        val rig = Rig(this, search, reachable = false)
        advanceTimeBy(9_999)
        assertEquals(QueueState.Initializing, rig.model.state)
        advanceTimeBy(2)
        assertEquals(QueueErrorCode.Connect, rig.model.error?.code)
        rig.server.isReachable = true
        advanceTimeBy(5_000)
        runCurrent()
        assertTrue("only when the member says so", rig.joins.isEmpty())
        rig.act { retry() }
        assertEquals(QueueState.Searching, rig.model.state)
    }

    @Test
    fun `a short loss of the network`() = rig { rig ->
        rig.pass(5_000)
        val began = rig.joinedAt
        rig.phone.network.value = null
        runCurrent()
        assertEquals(QueueState.Offline, rig.model.state)
        rig.phone.network.value = 1
        runCurrent()
        assertEquals(QueueState.Searching, rig.model.state)
        assertEquals(listOf(null, began), rig.joins.map { it.number("since") })
        rig.pass(5_000)
        assertEquals("exactly one join", 2, rig.joins.size)
    }

    @Test
    fun `leaves in the background and goes on soon after`() = rig { rig ->
        val began = rig.joinedAt
        rig.pass(5_000)
        rig.phone.foreground.value = false
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("queue:leave").size)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
        advanceTimeBy(30_000)
        assertEquals(1, rig.server.links.size)

        rig.phone.foreground.value = true
        runCurrent()
        assertEquals("35 seconds in all", QueueState.Widened, rig.model.state)
        assertEquals(began, rig.joins.last().number("since"))
        assertEquals(2, rig.joins.size)
    }

    @Test
    fun `asks before it searches again after a long time`() = rig { rig ->
        rig.pass(5_000)
        rig.phone.foreground.value = false
        runCurrent()
        rig.phone.slept = 600_000
        rig.phone.foreground.value = true
        runCurrent()
        assertEquals(QueueState.Timeout, rig.model.state)
        assertEquals(60_000L, rig.model.searchedMillis)
        assertEquals(1, rig.joins.size)
        rig.act { retry() }
        assertEquals(QueueState.Searching, rig.model.state)
        assertNull(rig.joins.last()["since"])
    }

    @Test
    fun `opens a game that was made meanwhile`() = rig { rig ->
        rig.pass(5_000)
        rig.phone.foreground.value = false
        runCurrent()
        rig.answers.add(0) { rig.refusal("already_in_game", "gameRef" to "cgame9") }
        rig.phone.foreground.value = true
        runCurrent()
        assertEquals(listOf<QueueSignal>(QueueSignal.OpenGame("cgame9")), rig.signals)
    }

    @Test
    fun `a match keeps the connection in the background`() = rig { rig ->
        rig.match()
        rig.phone.foreground.value = false
        advanceTimeBy(4_001)
        runCurrent()
        assertEquals(RealtimeStatus.Live, rig.phone.connection.status.value)
        assertEquals(listOf<QueueSignal>(QueueSignal.OpenGame("cgame1")), rig.signals)
    }
}
