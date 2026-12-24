package tech.playchess.replaychess.core.realtime.game

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameViewer
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.ViewerRole
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.TestPhone
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/** The cases of `apps/web/features/game/live/useGameSocket.test.ts` and what a phone adds, over the real frames. */
@OptIn(ExperimentalCoroutinesApi::class)
class LiveGameTest {
    /** One open game with a server that answers the join with [state]. */
    private class Rig(private val test: TestScope, var state: GameSnapshot, now: Long, pairCapped: Boolean = false) {
        val phone = TestPhone(test, wall = now - TestPhone.SERVER_AHEAD)
        val server = phone.server
        val games = LiveGames(phone.connection, phone.clock)
        val signals = mutableListOf<GameSignal>()

        /** Answers that come before the usual ones. Null: no answer at all. */
        val answers = mutableMapOf<String, () -> JsonObject?>()

        init {
            state = state.copy(serverNow = now)
            server.answer = { name, payload ->
                val special = answers[name]
                when {
                    special != null -> special()
                    name == "game:join" || name == "game:sync" || name == "spectate:join" -> snapshot(state)
                    name == "clock:ping" -> json("ok" to true, "c" to payload["c"], "s" to phone.clock.deviceMillis() + TestPhone.SERVER_AHEAD)
                    else -> json("ok" to true)
                }
            }
        }

        val live = games.open(GameDetail(state, pairCapped = pairCapped))
        val game: ClientGame get() = live.game.value
        val view: GameViewState get() = game.viewState(phone.clock.nowMillis())

        init {
            test.backgroundScope.launch { live.signals.collect { signals += it } }
            test.runCurrent()
        }

        fun snapshot(state: GameSnapshot) =
            json("ok" to true, "role" to "player", "state" to RcJson.encodeToJsonElement(GameSnapshot.serializer(), state))

        fun emit(name: String, vararg fields: Pair<String, Any?>) {
            server.emit(name, json("ref" to state.ref, *fields))
            test.runCurrent()
        }

        fun act(action: LiveGame.() -> Unit) {
            live.action()
            test.runCurrent()
        }

        fun count(command: String) = server.commandsNamed(command).size
    }

    private fun rig(name: String = "your_move", pairCapped: Boolean = false, body: suspend TestScope.(Rig) -> Unit) = runTest {
        val (game, now) = transcriptGame(name)
        body(Rig(this, game.state, now, pairCapped))
    }

    private fun aMove(state: GameSnapshot): String = Chess(state.fen).legalMoves().first { it.uci.length == 4 }.uci

    private fun justEnded(body: suspend TestScope.(Rig) -> Unit) = rig("over_checkmate_win", body = body)

    @Test
    fun `joins with the last event it knows and leaves at the end`() = rig { rig ->
        assertEquals(listOf(json("ref" to rig.state.ref, "lastSeq" to rig.state.seq)), rig.server.commandsNamed("game:join"))
        assertTrue(rig.game.joined)
        assertEquals(GameScreenState.YourMove, rig.view.primary)
        rig.act { close() }
        rig.act { close() }
        assertEquals(listOf(json("ref" to rig.state.ref)), rig.server.commandsNamed("game:leave"))
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
    }

    @Test
    fun `closed before it was open it never joins`() = runTest {
        val phone = TestPhone(this)
        LiveGames(phone.connection, phone.clock).open(GameDetail(transcriptGame("your_move").first.state)).close()
        runCurrent()
        assertTrue(phone.server.links.isEmpty())
    }

    @Test
    fun `shows a move at once and sends it`() = rig { rig ->
        rig.answers["game:move"] = { null }
        val move = aMove(rig.state)
        rig.act { move(move) }
        val sent = rig.server.commandsNamed("game:move").single()
        assertEquals(rig.state.absolutePly.toLong(), sent.number("ply"))
        assertEquals(move, sent.text("uci"))
        assertTrue(sent.text("clientMoveId")!!.matches(Regex("[A-Za-z0-9_-]{1,16}")))
        assertEquals(JsonPrimitive(false), sent["premove"])
        assertEquals(move, rig.game.state.moves.split(" ").last())
        assertNotNull(rig.game.pending)

        rig.server.reply("game:move", json("ok" to true, "seq" to rig.state.seq + 1, "ply" to rig.state.absolutePly + 1))
        runCurrent()
        assertNull("the answer confirms the move", rig.game.pending)
        assertEquals(move, rig.game.state.moves.split(" ").last())
    }

    @Test
    fun `every move has its own id`() = rig { rig ->
        val move = aMove(rig.state)
        rig.answers["game:move"] = { json("ok" to false, "code" to "illegal") }
        repeat(20) { rig.act { move(move) } }
        val ids = rig.server.commandsNamed("game:move").map { it.text("clientMoveId") }
        assertEquals(20, ids.size)
        assertEquals(20, ids.toSet().size)
    }

    @Test
    fun `sends a move again that came too fast`() = rig { rig ->
        var refusals = 1
        rig.answers["game:move"] = {
            if (refusals-- > 0) json("ok" to false, "code" to "rate_limited", "retryAfterMs" to 90) else json("ok" to true)
        }
        val move = aMove(rig.state)
        rig.act { move(move) }
        assertEquals("it waits on the board", move, rig.game.pending?.uci)
        advanceTimeBy(89)
        runCurrent()
        assertEquals(1, rig.count("game:move"))
        advanceTimeBy(1)
        runCurrent()
        val (first, second) = rig.server.commandsNamed("game:move")
        assertEquals(first, second)
        assertNull(rig.game.pending)
        assertEquals(move, rig.game.state.moves.split(" ").last())
    }

    @Test
    fun `takes a move back that the server never allows`() = rig { rig ->
        rig.answers["game:move"] = { json("ok" to false, "code" to "rate_limited", "retryAfterMs" to 60_000) }
        rig.act { move(aMove(rig.state)) }
        advanceTimeBy(3_001)
        runCurrent()
        assertEquals(4, rig.count("game:move"))
        assertNull(rig.game.pending)
        assertEquals(rig.state.moves, rig.game.state.moves)
        assertEquals("the board shows what the server has", 1, rig.count("game:sync"))
    }

    @Test
    fun `ignores other games and catches up after a gap`() = rig { rig ->
        val before = rig.game
        rig.server.emit("draw:offered", json("ref" to "cother000000000000000000001", "seq" to rig.state.seq + 1, "by" to "b"))
        runCurrent()
        assertEquals(before, rig.game)
        rig.emit("draw:offered", "seq" to rig.state.seq + 5, "by" to "b")
        assertEquals(1, rig.count("game:sync"))
    }

    @Test
    fun `an event that cannot be read is not lost`() = rig { rig ->
        rig.emit("move:applied", "seq" to "?")
        assertEquals(1, rig.count("game:sync"))
    }

    @Test
    fun `three failed attempts to catch up are a server error`() = rig { rig ->
        rig.answers["game:sync"] = { json("ok" to false, "code" to "internal") }
        repeat(3) {
            val reload = async { rig.live.reload() }
            runCurrent()
            assertFalse(reload.await())
        }
        assertEquals(GameScreenState.ServerError, rig.view.primary)
        rig.answers.clear()
        assertTrue(rig.live.reload())
        assertEquals(GameScreenState.YourMove, rig.view.primary)
    }

    @Test
    fun `says why a game cannot be opened`() {
        val expected = mapOf("not_found" to GameSignal.NotFound, "forbidden" to GameSignal.NotFound, "not_member" to GameSignal.NotMember)
        for ((code, signal) in expected) runTest {
            val phone = TestPhone(this)
            phone.server.answer = { name, _ -> if (name == "game:join") json("ok" to false, "code" to code) else json("ok" to true) }
            val live = LiveGames(phone.connection, phone.clock).open(GameDetail(transcriptGame("your_move").first.state))
            val signals = mutableListOf<GameSignal>()
            backgroundScope.launch { live.signals.collect { signals += it } }
            advanceTimeBy(10_000)
            assertEquals(listOf(signal), signals)
            assertEquals(1, phone.server.commandsNamed("game:join").size)
        }
    }

    @Test
    fun `opens the rematch and remembers who accepted it`() = justEnded { rig ->
        val next = "cnewgame000000000000000001"
        rig.act { offerRematch() }
        rig.emit("rematch:started", "seq" to rig.state.seq + 1, "newRef" to next, "colors" to json("w" to "a", "b" to "b"))
        assertEquals(listOf<GameSignal>(GameSignal.OpenGame(next)), rig.signals)
        assertFalse(rig.games.open(GameDetail(rig.state.copy(ref = next))).game.value.acceptedRematch)
    }

    @Test
    fun `an accepted rematch needs no message`() = justEnded { rig ->
        // On the wire the event is first and the answer second.
        val next = "cnewgame000000000000000002"
        rig.emit("rematch:offered", "seq" to rig.state.seq + 1, "by" to "b", "expiresAt" to rig.phone.clock.nowMillis() + 30_000)
        rig.answers["rematch:accept"] = { null }
        rig.act { answerRematch(accept = true) }
        rig.emit("rematch:started", "seq" to rig.state.seq + 2, "newRef" to next, "colors" to json("w" to "a", "b" to "b"))
        assertTrue(rig.games.open(GameDetail(rig.state.copy(ref = next))).game.value.acceptedRematch)
        rig.server.reply("rematch:accept", json("ok" to true, "newRef" to next))
        runCurrent()
        assertEquals(listOf<GameSignal>(GameSignal.OpenGame(next)), rig.signals)
        assertTrue(rig.games.open(GameDetail(rig.state.copy(ref = next))).game.value.acceptedRematch)
    }

    @Test
    fun `shows that the connection is down and joins again`() = rig { rig ->
        rig.phone.server.isReachable = false
        rig.server.link.drop()
        runCurrent()
        assertEquals(GameScreenState.Reconnecting, rig.view.primary)
        rig.server.isReachable = true
        advanceTimeBy(751)
        runCurrent()
        assertEquals(2, rig.count("game:join"))
        assertEquals(GameScreenState.Reconnected, rig.view.primary)
    }

    @Test
    fun `a move without a connection is sent after the next join`() = rig { rig ->
        rig.server.isReachable = false
        rig.server.link.drop()
        runCurrent()
        val move = aMove(rig.state)
        rig.act { move(move) }
        assertEquals(0, rig.count("game:move"))
        assertEquals(move, rig.game.outbox?.uci)
        rig.server.isReachable = true
        advanceTimeBy(751)
        runCurrent()
        assertEquals(listOf<String?>(move), rig.server.commandsNamed("game:move").map { it.text("uci") })
        assertNull(rig.game.outbox)
    }

    @Test
    fun `an offered draw shows at once and goes away when it is refused`() = rig { rig ->
        rig.answers["draw:offer"] = { null }
        rig.act { offerDraw() }
        assertEquals(GameScreenState.DrawSent, rig.view.primary)
        rig.server.reply("draw:offer", json("ok" to false, "code" to "draw_cooldown", "canOfferAtPly" to rig.state.absolutePly + 4))
        runCurrent()
        assertNull(rig.game.state.drawOffer)
        assertEquals(GameToastCode.DrawCooldown, rig.game.toast?.code)
        assertNotEquals(GameScreenState.DrawSent, rig.view.primary)
    }

    @Test
    fun `an answer that never comes takes the offer back and asks for the state`() = rig { rig ->
        rig.answers["draw:offer"] = { null }
        rig.act { offerDraw() }
        rig.server.ping()
        advanceTimeBy(5_001)
        runCurrent()
        assertNull(rig.game.state.drawOffer)
        assertEquals(1, rig.count("game:sync"))
    }

    @Test
    fun `an offer that breaks with the connection is no failure of the server`() = rig { rig ->
        rig.answers["draw:offer"] = { null }
        rig.act { offerDraw() }
        rig.server.isReachable = false
        rig.server.link.drop()
        runCurrent()
        assertNull(rig.game.state.drawOffer)
        assertEquals(0, rig.game.syncFailures)
        assertEquals(0, rig.count("game:sync"))
    }

    @Test
    fun `ready shows at once and goes away when it is too late`() = rig("study") { rig ->
        rig.answers["study:ready"] = { null }
        rig.act { ready() }
        assertEquals(true, rig.game.state.study?.ready?.get(Side.WHITE))
        assertEquals(GameScreenState.Study, rig.view.primary)
        rig.server.reply("study:ready", json("ok" to false, "code" to "phase"))
        runCurrent()
        assertEquals(false, rig.game.state.study?.ready?.get(Side.WHITE))
    }

    @Test
    fun `a rematch offer counts down to the time of the server`() = justEnded { rig ->
        rig.answers["rematch:offer"] = { null }
        rig.act { offerRematch() }
        assertEquals(GameScreenState.OverRematchSent, rig.view.primary)
        val until = rig.game.state.rematch!!.expiresAt + 1_234
        rig.server.reply("rematch:offer", json("ok" to true, "expiresAt" to until))
        runCurrent()
        assertEquals(until, rig.game.state.rematch?.expiresAt)

        rig.answers["rematch:cancel"] = { json("ok" to true) }
        rig.act { cancelRematch() }
        assertNull(rig.game.state.rematch)
        rig.answers["rematch:offer"] = { json("ok" to false, "code" to "expired") }
        rig.act { offerRematch() }
        assertNull(rig.game.state.rematch)
    }

    /** A server that has just started answers joins only when its games are restored. */
    @Test
    fun `joins again until the join is answered`() = rig { rig ->
        val later = rig.state.copy(seq = rig.state.seq + 5)
        rig.answers["game:join"] = { null }
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(2, rig.count("game:join"))
        repeat(2) {
            rig.server.ping()
            advanceTimeBy(7_500)
        }
        rig.server.ping()
        rig.answers["game:join"] = { rig.snapshot(later) }
        advanceTimeBy(2_001)
        runCurrent()
        assertEquals(3, rig.count("game:join"))
        assertEquals(later.seq, rig.game.state.seq)
        advanceTimeBy(5_000)
        assertEquals("no more after the answer", 3, rig.count("game:join"))
    }

    @Test
    fun `a server that is about to stop is asked again`() = rig { rig ->
        rig.answers["game:join"] = { json("ok" to false, "code" to "draining") }
        rig.phone.network.value = 2
        runCurrent()
        assertEquals(GameToastCode.Draining, rig.game.toast?.code)
        rig.answers.clear()
        advanceTimeBy(2_001)
        runCurrent()
        assertEquals(3, rig.count("game:join"))
        assertEquals(0, rig.game.syncFailures)
    }

    @Test
    fun `keeps the result with the ratings`() = rig { rig ->
        fun change(before: Int, delta: Int) = json("pool" to "blitz", "before" to before, "after" to before + delta, "delta" to delta, "provisional" to true)
        rig.emit("game:result", "seq" to rig.state.seq + 1)
        assertTrue(rig.signals.isEmpty())
        rig.emit("game:result", "seq" to rig.state.seq + 1, "ratings" to json("w" to change(2845, -121), "b" to change(2555, 121)))
        assertEquals(1, rig.signals.size)
        val ratings = (rig.signals.single() as GameSignal.Rated).ratings
        assertEquals(2724, ratings.w.after)
        assertEquals(ratings, rig.live.result.value?.ratings)
    }

    @Test
    fun `tells once that the game ended`() = rig { rig ->
        rig.emit(
            "game:ended",
            "seq" to rig.state.seq + 1,
            "winner" to "w",
            "method" to "resignation",
            "ply" to rig.state.absolutePly,
            "endedAt" to rig.phone.clock.nowMillis(),
            "clocks" to json("w" to 1000, "b" to 1000, "at" to rig.phone.clock.nowMillis()),
        )
        assertEquals(GameScreenState.OverResignWin, rig.view.primary)
        assertEquals(listOf<GameSignal>(GameSignal.Ended), rig.signals)
        rig.act { offerRematch() }
        assertEquals(1, rig.signals.size)
    }

    @Test
    fun `measures the clock while time matters and the app is visible`() = rig { rig ->
        fun pass() {
            rig.server.ping()
            advanceTimeBy(10_000)
            runCurrent()
        }
        assertEquals(1, rig.count("clock:ping"))
        pass()
        assertEquals(2, rig.count("clock:ping"))
        rig.phone.foreground.value = false
        pass()
        assertEquals(2, rig.count("clock:ping"))
        rig.phone.foreground.value = true
        pass()
        assertEquals(3, rig.count("clock:ping"))
    }

    @Test
    fun `a running game keeps the connection in the background and a finished one does not`() = rig { rig ->
        rig.phone.foreground.value = false
        runCurrent()
        assertEquals(RealtimeStatus.Live, rig.phone.connection.status.value)
        val over = transcriptGame("over_resign_win").first.state
        val end = over.copy(ref = rig.state.ref, seq = rig.state.seq + 1)
        rig.server.emit("game:snapshot", RcJson.encodeToJsonElement(GameSnapshot.serializer(), end))
        runCurrent()
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
    }

    @Test
    fun `a spectator watches and never keeps the connection`() = runTest {
        val (game, now) = transcriptGame("your_move")
        val rig = Rig(this, game.state.copy(you = GameViewer(ViewerRole.Spectator)), now)
        assertEquals(1, rig.count("spectate:join"))
        assertEquals(0, rig.count("game:join"))
        rig.phone.foreground.value = false
        runCurrent()
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
    }

    @Test
    fun `says once that the game counts for no rating`() = rig(pairCapped = true) { rig ->
        assertEquals(GameToastCode.PairCap, rig.game.toast?.code)
        rig.act { clearToast() }
        rig.phone.network.value = 2
        runCurrent()
        assertNotEquals(GameToastCode.PairCap, rig.game.toast?.code)
    }
}
