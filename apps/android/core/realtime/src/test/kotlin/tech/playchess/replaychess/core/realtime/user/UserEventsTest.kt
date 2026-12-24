package tech.playchess.replaychess.core.realtime.user

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.ImportErrorCode
import tech.playchess.replaychess.core.data.model.ReviewBank
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.game.LiveGameCard
import tech.playchess.replaychess.core.realtime.game.RunningGames
import tech.playchess.replaychess.core.realtime.testing.TestPhone
import tech.playchess.replaychess.core.realtime.wire.json
import java.io.File

/** The events for one user (`apps/web/lib/realtime/handlers`), their toasts, presence and the list of games to watch. */
@OptIn(ExperimentalCoroutinesApi::class)
class UserEventsTest {
    private class Rig(private val test: TestScope) {
        val phone = TestPhone(test)
        val server = phone.server
        val here = HandledHere()
        val events = UserEvents(phone.connection, here)
        val heard = record(events.events)
        val toasts = record(events.toasts)
        val resyncs = record(events.resync)

        init {
            test.runCurrent()
        }

        fun <T> record(flow: Flow<T>): List<T> = mutableListOf<T>().also { list ->
            test.backgroundScope.launch { flow.collect { list += it } }
            test.runCurrent()
        }

        fun emit(name: String, vararg fields: Pair<String, Any?>) {
            server.emit(name, json("v" to 1, *fields))
            test.runCurrent()
        }
    }

    private fun rig(body: suspend TestScope.(Rig) -> Unit) = runTest { body(Rig(this)) }

    @Test
    fun `is connected while somebody is signed in and the app is on the screen`() = rig { rig ->
        assertEquals(RealtimeStatus.Live, rig.phone.connection.status.value)
        rig.phone.foreground.value = false
        runCurrent()
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
        rig.phone.foreground.value = true
        runCurrent()
        assertEquals(RealtimeStatus.Live, rig.phone.connection.status.value)
    }

    @Test
    fun `reads what the server sends`() = rig { rig ->
        rig.emit(
            "analysis:progress",
            "gameRef" to GAME, "from" to 2, "gradedPlies" to 4, "totalPlies" to 60,
            "evals" to JsonArray(listOf(12, -29_998, 30).map(::JsonPrimitive)), "best" to "e2e4 -", "j" to "GB", "depthP50" to 18,
        )
        rig.emit("analysis:done", "gameRef" to GAME, "momentsCount" to 3, "bankAdded" to json("count" to 1, "plies" to JsonArray(listOf(JsonPrimitive(14)))), "bankDue" to 4)
        rig.emit("import:failed", "runRef" to GAME, "provider" to "lichess", "code" to "rate_limited", "retryAt" to "2026-12-24T19:00:00.000Z", "imported" to 9)
        rig.emit("review:text_ready", "gameRef" to GAME, "color" to "b", "status" to "ready", "promptVersion" to 2)
        rig.emit("games:changed")
        rig.emit("unknown:event")
        rig.emit("prefs:updated", "version" to "not a number")
        assertEquals(
            listOf(
                UserEvent.AnalysisProgress(GAME, 2, 4, 60, listOf(12, -29_998, 30), "e2e4 -", "GB", 18),
                UserEvent.AnalysisDone(GAME, momentsCount = 3, bankAdded = ReviewBank(1, listOf(14)), bankDue = 4),
                UserEvent.ImportFailed(GAME, AccountProvider.Lichess, ImportErrorCode.RateLimited, "2026-12-24T19:00:00.000Z", 9),
                UserEvent.ReviewTextReady(GAME, Side.BLACK, promptVersion = 2),
                UserEvent.GamesChanged(),
            ),
            rig.heard,
        )
    }

    /** The registry of the contracts lists every event the server may send to a user. */
    @Test
    fun `knows every event of the contracts`() {
        val contracts = File(System.getProperty("rc.repo"), "packages/contracts/src/socket")
        val names = Regex("\"([a-z]+:[a-z_]+)\": [A-Z]")
        val sent = listOf("user.ts", "analysis.ts").flatMap { file -> names.findAll(File(contracts, file).readText()).map { it.groupValues[1] } }
        assertTrue(sent.size >= 25)
        assertEquals(emptyList<String>(), sent - UserEvent.names)
        assertEquals(emptySet<String>(), UserEvent.names - sent.toSet())
    }

    @Test
    fun `a new membership gives the server a new token`() = rig { rig ->
        assertEquals(1, rig.phone.tokensFetched)
        rig.emit("entitlement:changed", "entitlement" to json("entitled" to false, "member" to false))
        assertEquals(1, rig.phone.tokensFetched)
        rig.emit("entitlement:changed", "entitlement" to json("entitled" to true, "member" to true), "cause" to "payment_succeeded")
        assertEquals(2, rig.phone.tokensFetched)
        assertEquals(listOf(json("token" to "token2")), rig.server.commandsNamed("session:refresh_token"))
    }

    @Test
    fun `tells about friend challenges`() = rig { rig ->
        rig.emit("challenge:accepted", "code" to CODE, "gameRef" to GAME, "by" to json("displayName" to " martin_k "))
        rig.emit("challenge:declined", "code" to CODE, "by" to json("displayName" to ""))
        rig.emit("challenge:declined", "code" to CODE, "by" to json("displayName" to "vera_b"))
        rig.emit("challenge:invited", "code" to CODE, "from" to json("displayName" to "martin_k"), "tc" to "3+2")
        rig.emit("challenge:invited", "code" to CODE, "from" to json(), "tc" to "soon")
        assertEquals(
            listOf(
                UserToast(
                    "chl:$CODE", "martin_k accepted your challenge", UserToast.Kind.Success,
                    UserToast.Action("Go to the Board", AppRoute.Game(GAME)),
                ),
                UserToast("chl:$CODE:declined", "Your friend declined. The link still works for someone else."),
                UserToast("chl:$CODE:declined", "vera_b declined. The link still works for someone else."),
                UserToast(
                    "chl:$CODE:invited", "martin_k challenges you to a new game (3+2)",
                    action = UserToast.Action("Accept", AppRoute.ChallengeInvite(CODE)), millis = 60_000,
                ),
                UserToast(
                    "chl:$CODE:invited", "Your opponent challenges you to a new game",
                    action = UserToast.Action("Accept", AppRoute.ChallengeInvite(CODE)), millis = 60_000,
                ),
            ),
            rig.toasts,
        )
    }

    @Test
    fun `is silent about what the screen shows itself`() = rig { rig ->
        val share = rig.here.challenge(CODE)
        rig.emit("challenge:accepted", "code" to CODE, "gameRef" to GAME, "by" to json("displayName" to "martin_k"))
        rig.emit("challenge:declined", "code" to CODE, "by" to json("displayName" to "martin_k"))
        val arena = rig.here.arena("friday")
        rig.emit("tournament:paired", "slug" to "friday", "gameRef" to GAME)
        val queue = rig.here.queue()
        rig.emit("queue:matched", "gameRef" to GAME)
        assertEquals(emptyList<UserToast>(), rig.toasts)
        assertEquals("the screen hears them", 2, rig.heard.size)

        for (open in listOf(share, arena, queue)) open.close()
        rig.emit("challenge:accepted", "code" to CODE, "gameRef" to GAME, "by" to json("displayName" to "martin_k"))
        rig.emit("tournament:paired", "slug" to "friday", "gameRef" to GAME)
        rig.emit("queue:matched", "gameRef" to GAME)
        assertEquals(
            listOf("martin_k accepted your challenge", "Your tournament game is ready", "Match found on another device"),
            rig.toasts.map { it.text },
        )
        assertEquals(List(3) { AppRoute.Game(GAME) }, rig.toasts.map { it.action?.route })
    }

    @Test
    fun `tells once about one thing`() = rig { rig ->
        repeat(2) {
            rig.emit("queue:matched", "gameRef" to GAME)
            rig.emit("milestone:awarded", "kind" to "streak", "key" to "7", "title" to "Seven days in a row")
            rig.emit("tournament:starting_soon", "slug" to "friday", "name" to " Friday Arena ", "startsAt" to 5)
        }
        rig.emit("tournament:starting_soon", "slug" to "friday", "name" to "Friday Arena", "startsAt" to 6)
        assertEquals(
            listOf("Match found on another device", "Seven days in a row", "Friday Arena starts in 5 minutes", "Friday Arena starts in 5 minutes"),
            rig.toasts.map { it.text },
        )
        assertEquals(UserToast.Kind.Achievement, rig.toasts[1].kind)
        assertEquals(AppRoute.Tournament("friday"), rig.toasts[2].action?.route)
    }

    @Test
    fun `never links to something that is no game or challenge`() = rig { rig ->
        rig.emit("challenge:accepted", "code" to CODE, "gameRef" to "../settings", "by" to json("displayName" to "martin_k"))
        rig.emit("challenge:invited", "code" to "../../x", "from" to json("displayName" to "martin_k"), "tc" to "3+2")
        rig.emit("queue:matched", "gameRef" to "https://evil.example")
        rig.emit("tournament:starting_soon", "slug" to "../x", "name" to "Friday Arena", "startsAt" to 5)
        rig.emit("tournament:paired", "slug" to "friday", "gameRef" to "x")
        assertEquals(emptyList<UserToast>(), rig.toasts)
    }

    @Test
    fun `says when events may have been lost`() = rig { rig ->
        rig.phone.foreground.value = false
        runCurrent()
        rig.server.useq += 3
        rig.phone.foreground.value = true
        runCurrent()
        assertEquals(1, rig.resyncs.size)
    }

    private fun TestScope.watch(rig: Rig, ticket: suspend () -> String?) = rig.record(Presence(rig.phone.connection).watch(GAME, ticket))

    @Test
    fun `shows whether a player is online`() = rig { rig ->
        var online = true
        rig.server.answer = { name, _ ->
            if (name == "presence:watch") json("ok" to true, "states" to JsonArray(listOf(json("userRef" to GAME, "online" to online)))) else json("ok" to true)
        }
        var tickets = 0
        val seen = watch(rig) { "ticket${++tickets}" }
        assertEquals(listOf(null, PlayerPresence(GAME, online = true)), seen)
        val activity = json("kind" to "game", "gameRef" to "cgame", "label" to "Blitz 5+3", "spectatable" to true)
        rig.emit("presence:state", "userRef" to "someone else", "online" to false)
        rig.emit("presence:state", "userRef" to GAME, "online" to true, "activity" to activity)
        assertEquals(PlayerPresence.Activity("game", "cgame", "Blitz 5+3", true), seen.last()?.activity)

        online = false
        repeat(9 * 6) {
            rig.server.ping()
            advanceTimeBy(10_000)
        }
        runCurrent()
        assertEquals("a new ticket after nine minutes", 2, tickets)
        assertEquals(PlayerPresence(GAME), seen.last())

        rig.phone.network.value = null
        runCurrent()
        assertNull("nobody knows without a connection", seen.last())
        rig.phone.network.value = 2
        runCurrent()
        assertEquals("and after a reconnect", 3, tickets)
        assertEquals(PlayerPresence(GAME), seen.last())
        assertEquals("ticket3", ((rig.server.commandsNamed("presence:watch").last()["targets"] as JsonArray).single() as JsonObject)["ticket"].let { (it as JsonPrimitive).content })
    }

    @Test
    fun `does not watch without a ticket and stops with the screen`() = rig { rig ->
        assertEquals(listOf(null), watch(rig) { null })
        assertEquals(0, rig.server.commandsNamed("presence:watch").size)
        val screen = launch { Presence(rig.phone.connection).watch(GAME) { "ticket" }.collect {} }
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("presence:watch").size)
        screen.cancel()
        runCurrent()
        assertEquals(listOf(json("userRefs" to JsonArray(listOf(JsonPrimitive(GAME))))), rig.server.commandsNamed("presence:unwatch"))
    }

    @Test
    fun `lists the games to watch`() = rig { rig ->
        val good = json(
            "ref" to GAME, "mode" to "ONLINE", "timeClass" to "blitz", "tcLabel" to "5+3", "ply" to 27, "spectators" to 3, "startedAt" to 5,
            "white" to json("name" to "vera_b", "rating" to 1500), "black" to json("name" to "martin_k"),
        )
        rig.server.answer = { _, _ -> json("ok" to true, "games" to JsonArray(listOf(good, json("ref" to "broken")))) }
        val running = RunningGames(rig.phone.connection, rig.phone.clock)
        val card = running.load()!!.single()
        assertEquals(LiveGameCard.Player("vera_b", 1500), card.white)
        assertEquals(14, card.moveNumber)
        running.load()
        assertEquals("not again for 15 seconds", 1, rig.server.commandsNamed("live:list").size)
        advanceTimeBy(15_000)
        rig.server.answer = { _, _ -> json("ok" to false, "code" to "not_member") }
        assertNull(running.load())
    }

    private companion object {
        const val GAME = "cm4x7k2p90001qz8h3v5t6y7u"
        const val CODE = "7KM2XQ4P"
    }
}
