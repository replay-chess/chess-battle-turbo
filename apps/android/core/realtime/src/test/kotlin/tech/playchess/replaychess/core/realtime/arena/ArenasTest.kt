package tech.playchess.replaychess.core.realtime.arena

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.MyTournament
import tech.playchess.replaychess.core.data.model.Participant
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.TestPhone
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.wire.json

/** What `useTournamentRoom.ts` does, and what a phone adds. */
@OptIn(ExperimentalCoroutinesApi::class)
class ArenasTest {
    private class Rig(private val test: TestScope) {
        val phone = TestPhone(test)
        val server = phone.server
        val here = HandledHere()
        val now: Long get() = phone.clock.deviceMillis() + TestPhone.SERVER_AHEAD

        /** What the server knows about the viewer. */
        var me: JsonObject? = viewer()
        var version = 5
        val special = mutableMapOf<String, () -> JsonObject?>()

        init {
            server.answer = { name, _ ->
                when {
                    name in special -> special.getValue(name)()
                    name == "tournament:watch" -> json("ok" to true, "standingsVersion" to version, "liveCount" to 3, "topBoard" to JsonNull, "me" to (me ?: JsonNull))
                    name == "tournament:find_match" -> {
                        me = viewer(searching = now)
                        json("ok" to true, "since" to now)
                    }
                    else -> json("ok" to true)
                }
            }
        }

        val arenas = Arenas(phone.connection, phone.clock, here)
        val events = mutableListOf<ArenaEvent>()
        val pairing: ArenaPairing get() = arenas.pairingNow(SLUG)

        fun viewer(searching: Long? = null, game: String? = null) =
            json("searching" to (searching?.let { json("since" to it) } ?: JsonNull), "inGameRef" to game)

        fun open(strip: Boolean = false): ArenaRoom = arenas.open(SLUG, myRef = "cme", strip = strip).also { room ->
            test.backgroundScope.launch { room.events.collect { events += it } }
            test.runCurrent()
        }

        fun emit(name: String, vararg fields: Pair<String, Any?>, slug: String = SLUG) {
            server.emit(name, json("slug" to slug, "at" to now, *fields))
            test.runCurrent()
        }

        fun pair(ref: String = "cgame1") = emit(
            "tournament:paired",
            "gameRef" to ref, "color" to "w", "opponent" to json("ref" to "cop", "displayName" to "vera_b"), "positionLabel" to "Opera",
        )

        fun find(): FindResult? {
            var result: FindResult? = null
            test.backgroundScope.launch { result = arenas.findMatch(SLUG) }
            test.runCurrent()
            return result
        }

        fun reconnect() {
            phone.network.value = (phone.network.value ?: 0) + 1
            test.runCurrent()
        }
    }

    private fun rig(body: suspend TestScope.(Rig) -> Unit) = runTest { body(Rig(this)) }

    @Test
    fun `watches the arena while its screen is open`() = rig { rig ->
        val room = rig.open()
        assertEquals(listOf(json("slug" to SLUG)), rig.server.commandsNamed("tournament:watch"))
        assertEquals(ArenaLive(isKnown = true, liveGames = 3), room.live.value)
        assertTrue(rig.here.hasArena(SLUG))
        advanceTimeBy(2_001)
        assertEquals(listOf<ArenaEvent>(ArenaEvent.Connected(5)), rig.events)

        rig.reconnect()
        assertEquals(2, rig.server.commandsNamed("tournament:watch").size)
        room.setVisible(false)
        runCurrent()
        assertFalse(rig.here.hasArena(SLUG))
        room.close()
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("tournament:unwatch").size)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
    }

    @Test
    fun `says that an arena is gone`() = rig { rig ->
        rig.special["tournament:watch"] = { json("ok" to false, "code" to "not_found") }
        rig.open()
        assertEquals(listOf<ArenaEvent>(ArenaEvent.Unknown), rig.events)
    }

    @Test
    fun `passes on what happens in this arena only`() = rig { rig ->
        val room = rig.open()
        rig.emit("tournament:ending_soon", "endsAt" to 77)
        rig.emit("tournament:ending_soon", "endsAt" to 78, slug = "another")
        rig.emit("tournament:ended", "finalVersion" to 9)
        rig.emit("tournament:updated", "fields" to JsonArray(emptyList()), "startsAt" to 500, "delayed" to true)
        rig.emit("tournament:something_new")
        assertEquals(
            listOf(ArenaEvent.EndingSoon(77), ArenaEvent.Ended(9), ArenaEvent.Updated(startsAt = 500, delayed = true)),
            rig.events.toList(),
        )
        assertEquals(500L, room.live.value.delayedTo)
    }

    @Test
    fun `the line above a game hears only what it shows`() = rig { rig ->
        rig.open(strip = true)
        rig.emit("tournament:player_joined", "player" to json("ref" to "cnew"), "count" to 4, "seed" to 2)
        rig.emit("tournament:ending_soon", "endsAt" to 77)
        assertEquals(listOf<ArenaEvent>(ArenaEvent.EndingSoon(77)), rig.events)
        assertFalse(rig.here.hasArena(SLUG))
    }

    @Test
    fun `the arena can close while the line above its game stays`() = rig { rig ->
        val arena = rig.open()
        val line = rig.open(strip = true)
        arena.close()
        runCurrent()
        assertEquals(0, rig.server.commandsNamed("tournament:unwatch").size)
        line.close()
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("tournament:unwatch").size)
    }

    @Test
    fun `shows the top board and the number of games`() = rig { rig ->
        val room = rig.open()
        rig.emit("tournament:top_board", "gameRef" to "cgame", "moveNo" to 12, "fen" to "8/8/8/8/8/8/8/8 w - - 0 1", "liveCount" to 8)
        assertEquals("cgame", room.live.value.topBoard?.gameRef)
        assertEquals(8, room.live.value.liveGames)
        rig.emit("tournament:game_ended", "gameRef" to "cgame", "liveCount" to 7)
        assertEquals(7, room.live.value.liveGames)
        rig.emit("tournament:player_joined", "player" to json("ref" to "cnew"), "count" to 4, "seed" to 2)
        assertEquals(mapOf("cnew" to rig.now), room.live.value.justJoined)
    }

    @Test
    fun `finds a match and opens it after five seconds`() = rig { rig ->
        rig.open()
        assertEquals(FindResult.Searching, rig.find())
        assertEquals(PairingState.Searching, rig.pairing.state)
        assertFalse(rig.pairing.pending)
        rig.emit("tournament:game_started", "gameRef" to "cgame1", "whiteRef" to "cme", "blackRef" to "cop", "liveCount" to 4)
        rig.pair()
        assertEquals(PairingState.Matched, rig.pairing.state)
        rig.emit("tournament:game_started", "gameRef" to "cgame1", "whiteRef" to "cme", "blackRef" to "cop", "liveCount" to 4)
        assertEquals("the card counts down", PairingState.Matched, rig.pairing.state)
        rig.events.clear()
        advanceTimeBy(4_999)
        assertTrue(rig.events.none { it is ArenaEvent.OpenGame })
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1, rig.events.count { it == ArenaEvent.OpenGame("cgame1") })

        rig.arenas.openedGame(SLUG, "cgame1")
        runCurrent()
        assertEquals("vera_b", rig.pairing.opponent?.displayName)
        rig.emit("tournament:game_ended", "gameRef" to "cgame1", "liveCount" to 3)
        assertEquals(ArenaPairing(), rig.pairing)
    }

    @Test
    fun `does not open a game over another screen`() = rig { rig ->
        val room = rig.open()
        rig.find()
        room.setVisible(false)
        rig.pair()
        rig.me = rig.viewer(game = "cgame1")
        advanceTimeBy(20_000)
        assertTrue(rig.events.none { it is ArenaEvent.OpenGame })
        room.setVisible(true)
        runCurrent()
        assertEquals(1, rig.events.count { it is ArenaEvent.OpenGame })
    }

    @Test
    fun `a refused search says why`() = rig { rig ->
        rig.open()
        rig.special["tournament:find_match"] = { json("ok" to false, "code" to "rate_limited", "retryAfterMs" to 1_500) }
        assertEquals(FindResult.Refused("rate_limited", retryAfterMillis = 1_500), rig.find())
        assertEquals(ArenaPairing(), rig.pairing)
    }

    @Test
    fun `searches again when the server forgot it`() = rig { rig ->
        rig.open()
        rig.find()
        val since = rig.pairing.since
        advanceTimeBy(4_000)
        rig.me = rig.viewer()
        rig.reconnect()
        assertEquals(2, rig.server.commandsNamed("tournament:find_match").size)
        assertEquals("the timer goes on", since, rig.pairing.since)

        rig.reconnect()
        assertEquals("the server knows it", 2, rig.server.commandsNamed("tournament:find_match").size)
    }

    @Test
    fun `a search goes on without the screen`() = rig { rig ->
        val room = rig.open()
        rig.find()
        room.close()
        runCurrent()
        assertEquals(RealtimeStatus.Live, rig.phone.connection.status.value)
        rig.reconnect()
        assertEquals(2, rig.server.commandsNamed("tournament:find_match").size)
        rig.arenas.cancelSearch(SLUG)
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("tournament:cancel_search").size)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
    }

    @Test
    fun `stops searching in the background and says so`() = rig { rig ->
        rig.open()
        rig.find()
        rig.phone.foreground.value = false
        runCurrent()
        assertEquals(1, rig.server.commandsNamed("tournament:cancel_search").size)
        assertEquals(RealtimeStatus.Idle, rig.phone.connection.status.value)
        rig.me = rig.viewer()
        rig.phone.foreground.value = true
        runCurrent()
        assertEquals(PairingState.Idle, rig.pairing.state)
        assertEquals(SearchEnd.LeftApp, rig.pairing.banner)
        assertEquals(1, rig.server.commandsNamed("tournament:find_match").size)
        rig.arenas.dismissBanner(SLUG)
        runCurrent()
        assertNull(rig.pairing.banner)
    }

    @Test
    fun `the end of a search has a reason`() = rig { rig ->
        rig.open()
        rig.find()
        rig.emit("tournament:search_ended", "reason" to "moved")
        assertEquals(ArenaPairing(banner = SearchEnd.Moved), rig.pairing)
        rig.find()
        rig.emit("tournament:search_ended", "reason" to "maintenance")
        assertEquals(ArenaPairing(), rig.pairing)
    }

    @Test
    fun `sign-out forgets everything`() = rig { rig ->
        rig.open()
        rig.find()
        rig.phone.signedIn.value = false
        runCurrent()
        assertTrue(rig.arenas.pairings.value.isEmpty())
    }

    @Test
    fun `seeds move when somebody joins or leaves`() {
        val list = listOf("a", "b", "c").mapIndexed { index, ref -> Participant(Person(ref), seed = index + 1) }
        val me = MyTournament(seed = 2, of = 3)
        val joined = ArenaEvent.PlayerJoined(Person("n"), count = 4, seed = 2, at = 1_798_137_000_000)
        val longer = list.after(joined)
        assertEquals(listOf("a" to 1, "n" to 2, "b" to 3, "c" to 4), longer.map { it.player.ref to it.seed })
        assertEquals("2026-12-24T18:30:00.000Z", longer[1].joinedAt)
        assertEquals("twice is once", longer, longer.after(joined))
        assertEquals(MyTournament(seed = 3, of = 4), me.after(joined, "b"))
        assertEquals(MyTournament(seed = 2, of = 4), me.after(joined, "n"))

        val left = ArenaEvent.PlayerLeft("a", count = 3)
        assertEquals(listOf("n" to 1, "b" to 2, "c" to 3), longer.after(left).map { it.player.ref to it.seed })
        assertEquals(MyTournament(seed = 2, of = 3), MyTournament(seed = 3, of = 4).after(left, "b", longer))
        assertEquals(longer, longer.after(ArenaEvent.PlayerLeft("unknown", 3)))
    }

    @Test
    fun `the own row follows the standings`() {
        fun row(ref: String, rank: Int, before: Int?) = StandingRow(rank, before, Person(ref), score = 9)
        val me = MyTournament(of = 10, row = StandingRow(7, null, Person("me"), score = 4))
        val passed = ArenaEvent.StandingsDelta(2, 11, listOf(row("x", 3, 9)))
        assertEquals(8, me.after(passed, "me").row?.rank)
        assertEquals(11, me.after(passed, "me").of)
        val own = ArenaEvent.StandingsDelta(2, 11, listOf(row("me", 3, 7)))
        assertEquals(row("me", 3, 7), me.after(own, "me").row)
        assertEquals(MyTournament(), MyTournament().after(own, "me"))
    }

    private companion object {
        const val SLUG = "christmas-eve-arena"
    }
}
