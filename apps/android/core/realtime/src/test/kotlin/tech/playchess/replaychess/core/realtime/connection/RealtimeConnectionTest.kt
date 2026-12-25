package tech.playchess.replaychess.core.realtime.connection

import app.cash.turbine.test
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Connecting
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Idle
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Live
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Offline
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Reconnecting
import tech.playchess.replaychess.core.data.service.RealtimeStatus.Unauthorized
import tech.playchess.replaychess.core.data.service.RealtimeStatus.UpgradeRequired
import tech.playchess.replaychess.core.realtime.testing.TestPhone
import tech.playchess.replaychess.core.realtime.wire.json

@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeConnectionTest {
    /** Connected, with an open hold for [reason]. */
    private fun live(reason: RealtimeHold = RealtimeHold.User, body: suspend TestScope.(TestPhone) -> Unit) = runTest {
        val phone = TestPhone(this)
        phone.connection.hold(reason)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        body(phone)
    }

    /** Time passes and the server pings, as it does every 10 seconds. */
    private fun TestScope.passWithPings(phone: TestPhone, millis: Long) {
        val end = currentTime + millis
        while (currentTime < end) {
            advanceTimeBy(minOf(10_000, end - currentTime))
            runCurrent()
            if (!phone.server.link.isClosed) phone.server.ping()
            runCurrent()
        }
    }

    @Test
    fun `connects for the first hold and shakes hands`() = runTest {
        val phone = TestPhone(this)
        assertEquals(Idle, phone.connection.status.value)
        assertTrue(phone.server.links.isEmpty())

        phone.connection.hold(RealtimeHold.User)
        runCurrent()

        assertEquals(listOf(Connecting, Live), phone.statuses)
        val expected = json("token" to "token1", "proto" to 2, "build" to "android-1.0.0(1)")
        assertEquals(expected, phone.server.link.auth)
        // The greeting told the time of the server.
        assertEquals(TestPhone.SERVER_AHEAD, phone.clock.offsetMillis.value)
    }

    @Test
    fun `stays away while nobody is signed in`() = runTest {
        val phone = TestPhone(this, signedIn = false)
        phone.connection.hold(RealtimeHold.User)
        runCurrent()
        assertTrue(phone.server.links.isEmpty())
        assertEquals(0, phone.tokensFetched)

        phone.signedIn.value = true
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
    }

    @Test
    fun `answers a ping`() = live { phone ->
        phone.server.ping()
        runCurrent()
        assertEquals("3", phone.server.link.frames.last())
    }

    @Test
    fun `says goodbye when the last hold ends`() = runTest {
        val phone = TestPhone(this)
        val user = phone.connection.hold(RealtimeHold.User)
        val game = phone.connection.hold(RealtimeHold.Game)
        runCurrent()
        user.close()
        user.close()
        runCurrent()
        assertEquals("closing twice must not end the other hold", Live, phone.connection.status.value)
        game.close()
        runCurrent()
        assertEquals(Idle, phone.connection.status.value)
        assertEquals("41", phone.server.link.frames.last())
        assertTrue(phone.server.link.isClosed)
        advanceTimeBy(60_000)
        assertEquals(1, phone.server.links.size)
    }

    @Test
    fun `a command gets its answer`() = live { phone ->
        phone.server.answer = { name, payload ->
            when (name) {
                "clock:ping" -> json("ok" to true, "c" to payload["c"], "s" to 5)
                "game:join" -> json("ok" to false, "code" to "not_found", "message" to "no")
                else -> null
            }
        }
        assertEquals(CommandResult.Ok(json("ok" to true, "c" to 1, "s" to 5)), phone.connection.command("clock:ping", json("c" to 1)))
        val refused = phone.connection.command("game:join", json("ref" to "x")) as CommandResult.Failed
        assertEquals("not_found", refused.code)
        assertEquals(JsonPrimitive("no"), refused.payload?.get("message"))

        val before = currentTime
        val lost = phone.connection.command("nobody:knows", json(), timeoutMillis = 700) as CommandResult.Failed
        assertEquals(CommandResult.TIMEOUT, lost.code)
        assertEquals(700, currentTime - before)
    }

    @Test
    fun `a command without a connection fails at once`() = runTest {
        val phone = TestPhone(this)
        val result = phone.connection.command("clock:ping", json("c" to 1)) as CommandResult.Failed
        assertEquals(CommandResult.NOT_CONNECTED, result.code)
        assertEquals(0, currentTime)
    }

    @Test
    fun `events arrive in the order of the wire, together with the answers`() = live { phone ->
        val heard = mutableListOf<String>()
        phone.connection.listen(
            object : RealtimeHub.Listener {
                override fun onEvent(name: String, payload: JsonObject) {
                    heard += name
                }
            },
        )
        phone.server.answer = { _, _ -> null }
        phone.connection.request("game:move", json("uci" to "e2e4")) { heard += "ack" }
        // The server tells everybody in the room first and then answers the player.
        phone.server.emit("move:applied", json("seq" to 1))
        phone.server.link.say("""430[{"ok":true}]""")
        phone.server.emit("move:applied", json("seq" to 2))
        phone.server.emit("clock:sync", json("seq" to 3))
        runCurrent()
        assertEquals(listOf("move:applied", "ack", "move:applied", "clock:sync"), heard)
    }

    @Test
    fun `a collector gets every event with its name, also without a payload`() = live { phone ->
        val notices = async { phone.connection.events("system:notice").take(3).toList() }
        runCurrent()
        phone.server.emit("system:notice", json("id" to "a"))
        phone.server.emit("games:changed", json("id" to "b"))
        phone.server.emit("system:notice", JsonNull)
        phone.server.emit("system:notice", json("id" to "c"))
        assertEquals(listOf(json("id" to "a"), json(), json("id" to "c")), notices.await())
    }

    @Test
    fun `eighteen seconds without a ping are the end of the connection`() = live { phone ->
        phone.server.answer = { _, _ -> null }
        val open = async { phone.connection.command("game:move", json(), timeoutMillis = 60_000) }
        advanceTimeBy(17_999)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(Reconnecting, phone.connection.status.value)
        assertEquals(CommandResult.NOT_CONNECTED, (open.await() as CommandResult.Failed).code)
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(2, phone.server.links.size)
        assertEquals("a token that is good for long is used again", 1, phone.tokensFetched)
    }

    @Test
    fun `waits longer after every failure and starts again after a success`() = live { phone ->
        phone.server.isReachable = false
        phone.server.link.drop()
        runCurrent()
        val attempts = mutableListOf<Long>()
        repeat(9) {
            val known = phone.server.links.size
            val from = currentTime
            while (phone.server.links.size == known) advanceTimeBy(1)
            attempts += currentTime - from
            runCurrent()
        }
        val limits = listOf(250L..750L, 500L..1500L, 1000L..3000L, 2000L..5000L) + List(5) { 2500L..5001L }
        for ((wait, limit) in attempts.zip(limits)) assertTrue("$wait not in $limit of $attempts", wait in limit)

        phone.server.isReachable = true
        advanceTimeBy(5_001)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        phone.server.link.drop()
        runCurrent()
        assertEquals(Reconnecting, phone.connection.status.value)
        advanceTimeBy(751)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
    }

    @Test
    fun `the first connection is not a reconnection, however often it fails`() = runTest {
        val phone = TestPhone(this)
        phone.server.isReachable = false
        phone.connection.hold(RealtimeHold.User)
        advanceTimeBy(20_000)
        assertEquals(listOf(Connecting), phone.statuses)
        phone.server.isReachable = true
        advanceTimeBy(5_001)
        assertEquals(listOf(Connecting, Live), phone.statuses)
    }

    @Test
    fun `a server that says nothing is given up after ten seconds`() = runTest {
        val phone = TestPhone(this)
        phone.server.isSilent = true
        phone.connection.hold(RealtimeHold.User)
        advanceTimeBy(9_999)
        assertTrue(!phone.server.link.isClosed)
        phone.server.isSilent = false
        advanceTimeBy(752)
        runCurrent()
        assertTrue(phone.server.links.first().isClosed)
        assertEquals(Live, phone.connection.status.value)
    }

    @Test
    fun `a refusal for another reason is not the end`() = runTest {
        val phone = TestPhone(this)
        phone.server.refusal = "rate_limited"
        phone.connection.hold(RealtimeHold.User)
        runCurrent()
        assertEquals(Connecting, phone.connection.status.value)
        phone.server.refusal = null
        advanceTimeBy(751)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(1, phone.tokensFetched)
    }

    @Test
    fun `asks for new sign-ins until one works`() = live { phone ->
        phone.server.refusal = "unauthorized"
        phone.server.link.drop()
        advanceTimeBy(751)
        runCurrent()
        val started = phone.clock.nowMillis()
        assertEquals(Unauthorized, phone.connection.status.value)
        val auth = phone.connection.auth.value as RealtimeAuth.Refreshing
        assertEquals(3_000, auth.retryAt - auth.since)
        assertTrue(started - auth.since in 0..751)

        phone.tokenAnswer = { SocketTokens.Answer.Refused }
        advanceTimeBy(9_000)
        assertEquals(auth.since, (phone.connection.auth.value as RealtimeAuth.Refreshing).since)
        assertEquals(Unauthorized, phone.connection.status.value)

        phone.server.refusal = null
        phone.tokenAnswer = { SocketTokens.Answer.Token(SocketToken("fresh", phone.expiresIn(3600))) }
        advanceTimeBy(3_000)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(JsonPrimitive("fresh"), phone.server.link.auth?.get("token"))
        assertTrue(phone.connection.auth.value is RealtimeAuth.Recovered)
        advanceTimeBy(3_001)
        assertEquals(RealtimeAuth.Ok, phone.connection.auth.value)
    }

    @Test
    fun `gives up on the sign-in after two minutes and tries again on return`() = runTest {
        val phone = TestPhone(this)
        phone.tokenAnswer = { SocketTokens.Answer.Refused }
        phone.connection.hold(RealtimeHold.Game)
        advanceTimeBy(119_000)
        assertTrue(phone.connection.auth.value is RealtimeAuth.Refreshing)
        advanceTimeBy(4_000)
        assertEquals(RealtimeAuth.Failed, phone.connection.auth.value)
        val asked = phone.tokensFetched
        advanceTimeBy(60_000)
        assertEquals(asked, phone.tokensFetched)

        phone.tokenAnswer = { SocketTokens.Answer.Token(SocketToken("t", phone.expiresIn(3600))) }
        phone.foreground.value = false
        runCurrent()
        phone.foreground.value = true
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(RealtimeAuth.Ok, phone.connection.auth.value)
    }

    @Test
    fun `comes back with a new token when the server ends the session`() = live { phone ->
        passWithPings(phone, 20_000)
        phone.server.link.say("41")
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(JsonPrimitive("token2"), phone.server.link.auth?.get("token"))
        assertEquals(2, phone.server.links.size)

        // At once again: this must not become a loop.
        phone.server.link.say("41")
        runCurrent()
        assertEquals(Reconnecting, phone.connection.status.value)
        assertEquals(2, phone.server.links.size)
    }

    @Test
    fun `stops for good when the app is too old`() = runTest {
        val phone = TestPhone(this)
        phone.server.refusal = "upgrade_required"
        phone.connection.hold(RealtimeHold.User)
        advanceTimeBy(60_000)
        assertEquals(listOf(Connecting, UpgradeRequired), phone.statuses)
        assertEquals(1, phone.server.links.size)
        phone.network.value = 2
        phone.connection.hold(RealtimeHold.Game)
        advanceTimeBy(60_000)
        assertEquals(1, phone.server.links.size)
        assertEquals(UpgradeRequired, phone.connection.status.value)
    }

    @Test
    fun `gives the server a new token two minutes before the old one ends`() = live { phone ->
        passWithPings(phone, 3_470_000)
        assertTrue(phone.server.commandsNamed("session:refresh_token").isEmpty())
        passWithPings(phone, 20_000)
        assertEquals(listOf(json("token" to "token2")), phone.server.commandsNamed("session:refresh_token"))
        assertEquals(1, phone.server.links.size)
    }

    @Test
    fun `renews the token on demand`() = live { phone ->
        assertTrue(phone.connection.renewToken())
        assertEquals(listOf(json("token" to "token2")), phone.server.commandsNamed("session:refresh_token"))
    }

    @Test
    fun `the same network comes back before the socket noticed`() = live { phone ->
        phone.network.value = null
        runCurrent()
        assertEquals(Offline, phone.connection.status.value)
        phone.network.value = 1
        runCurrent()
        assertEquals(listOf(Connecting, Live, Offline, Live), phone.statuses)
        assertEquals(1, phone.server.links.size)
    }

    @Test
    fun `another network needs another connection, at once`() = live { phone ->
        phone.network.value = 2
        runCurrent()
        assertEquals(listOf(Connecting, Live, Reconnecting, Live), phone.statuses)
        assertEquals(2, phone.server.links.size)
        assertTrue(phone.server.links.first().isClosed)
    }

    @Test
    fun `without a network it waits for one`() = live { phone ->
        phone.network.value = null
        runCurrent()
        phone.server.link.drop()
        advanceTimeBy(60_000)
        assertEquals(Offline, phone.connection.status.value)
        assertEquals(1, phone.server.links.size)
        phone.network.value = 1
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
    }

    @Test
    fun `leaves in the background, so that the server sends pushes`() = live(RealtimeHold.User) { phone ->
        phone.foreground.value = false
        runCurrent()
        assertEquals(Idle, phone.connection.status.value)
        assertEquals("41", phone.server.link.frames.last())
        advanceTimeBy(60_000)
        assertEquals(1, phone.server.links.size)
        phone.foreground.value = true
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(2, phone.server.links.size)
    }

    @Test
    fun `keeps a running game in the background`() = live(RealtimeHold.Game) { phone ->
        phone.foreground.value = false
        passWithPings(phone, 60_000)
        assertEquals(Live, phone.connection.status.value)
        // And connects again when the connection breaks there.
        phone.server.link.drop()
        advanceTimeBy(751)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertEquals(2, phone.server.links.size)
    }

    @Test
    fun `a phone that slept does not trust the old connection`() = live(RealtimeHold.Game) { phone ->
        phone.foreground.value = false
        runCurrent()
        phone.slept = 18_000
        phone.foreground.value = true
        runCurrent()
        assertEquals(2, phone.server.links.size)
        assertEquals(listOf(Connecting, Live, Reconnecting, Live), phone.statuses)
    }

    @Test
    fun `tells after a reconnect that events were lost`() = live { phone ->
        phone.connection.resync.test {
            fun reconnect() {
                phone.server.link.drop()
                advanceTimeBy(751)
                runCurrent()
                assertEquals(Live, phone.connection.status.value)
            }

            phone.server.emit("import:progress", json("useq" to 4))
            phone.server.useq = 4
            reconnect()
            expectNoEvents()

            phone.server.useq = 6
            reconnect()
            awaitItem()

            reconnect()
            expectNoEvents()

            phone.server.bootId = "boot2"
            phone.server.useq = 0
            reconnect()
            awaitItem()
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `sign-out ends everything and forgets the token`() = live { phone ->
        phone.signedIn.value = false
        runCurrent()
        assertEquals(Idle, phone.connection.status.value)
        assertEquals("41", phone.server.link.frames.last())
        phone.signedIn.value = true
        runCurrent()
        assertEquals(JsonPrimitive("token2"), phone.server.link.auth?.get("token"))
    }

    @Test
    fun `leaves before the session ends and waits for the next person`() = live { phone ->
        phone.connection.leave()
        assertEquals(Idle, phone.connection.status.value)
        assertEquals("41", phone.server.link.frames.last())
        runCurrent()
        assertEquals("The person is still signed in", Idle, phone.connection.status.value)
        phone.signedIn.value = false
        runCurrent()
        phone.signedIn.value = true
        runCurrent()
        assertEquals(JsonPrimitive("token2"), phone.server.link.auth?.get("token"))
    }

    @Test
    fun `joins now and after every reconnect`() = live { phone ->
        var joins = 0
        val room = phone.connection.onEveryConnect { joins++ }
        runCurrent()
        assertEquals(1, joins)
        phone.network.value = 2
        runCurrent()
        assertEquals(2, joins)
        room.close()
        phone.network.value = 3
        runCurrent()
        assertEquals(2, joins)
    }

    @Test
    fun `strange frames change nothing`() = live { phone ->
        for (frame in listOf("", "9", "42", "42[", "42{}", "42[1,2]", "43", "4399[{\"ok\":true}]", "44", "451-[\"x\"]", "6")) phone.server.link.say(frame)
        runCurrent()
        // `44` is a refusal without a reason: connect again.
        assertEquals(Reconnecting, phone.connection.status.value)
        advanceTimeBy(751)
        runCurrent()
        assertEquals(Live, phone.connection.status.value)
        assertNull(phone.server.link.auth?.get("ref"))
        assertNotNull(phone.server.link.auth?.get("token"))
    }
}
