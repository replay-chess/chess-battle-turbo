package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.store.InstallationFile
import tech.playchess.replaychess.core.data.store.OutboxFile
import tech.playchess.replaychess.core.data.testing.FakeAnalytics
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.FakePhone
import tech.playchess.replaychess.core.data.testing.application
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork
import tech.playchess.replaychess.core.data.testing.testConfig
import tech.playchess.replaychess.core.data.testing.textStore
import java.util.Optional

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class AccountSessionTest {
    private val phone = FakePhone()
    private val signals = ApiSignals()
    private val analytics = FakeAnalytics()
    private val log = mutableListOf<String>()
    private var me: () -> JsonElement = { meOf("anna") }
    private val api = FakeApi { request ->
        log += "${request.method} ${request.path}"
        answer(request)
    }
    private lateinit var file: DataFile
    private var mayPush = true
    private var token: String? = null
    private val tokens = object : PushTokenSource {
        override val isAvailable = true

        override suspend fun token(): String? = token
    }

    private fun meOf(name: String) = json("""{"user":{"ref":"ref-$name","name":"$name"},"entitlement":{"state":"none"}}""")

    private fun answer(request: ApiRequest<*>): JsonElement = when (request.path) {
        "/api/me" -> me()
        "/api/me/push-devices" -> json("""{"id":"d1"}""")
        "/api/train/attempts" -> json("""{"results":[]}""")
        else -> JsonPrimitive("")
    }

    @Before
    fun open() {
        file = DataFile(application)
    }

    @After
    fun close() = file.close()

    private inner class World(scope: TestScope, val auth: FakeAuth, steps: Set<SignOutStep> = emptySet()) {
        val accounts = textStore(scope.backgroundScope)
        val preferences = AccountPreferences(
            api, auth, AccountFile(accounts), DeviceFile(textStore(scope.backgroundScope)), scope.backgroundScope,
        )
        val outbox = AccountOutbox(api, auth, OutboxFile(file), { }, scope.backgroundScope, StandardTestDispatcher(scope.testScheduler))
        val installation = InstallationFile(textStore(scope.backgroundScope))
        val push = PushRegistrar(api, auth, installation, preferences, PushPermission("tech.playchess.app") { mayPush }, testConfig, scope.backgroundScope, Optional.of(tokens))
        val session = AccountSession(api, auth, signals, phone, preferences, outbox, push, analytics, steps, scope.backgroundScope)

        init {
            scope.runCurrent()
        }
    }

    private val SessionStore.name: String? get() = state.value.me?.user?.name

    @Test
    fun `a sign-in loads me once and tells the analytics who it is`() = runTest {
        val world = World(this, FakeAuth(AuthUser.None))
        assertEquals(SessionState.SignedOut, world.session.state.value)
        assertTrue(api.sent.isEmpty())
        world.auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        assertEquals("anna", world.session.name)
        assertEquals(1, api.sent.size)
        assertEquals(listOf("identify ref-anna"), analytics.calls)
    }

    @Test
    fun `a cold start shows what the phone knows, then what the server says`() = runTest {
        api.saved["/api/me"] = meOf("saved")
        val world = World(this, FakeAuth(AuthUser.Loading(FakeAuth.ANNA)))
        assertEquals("saved" to true, world.session.run { name to (state.value as SessionState.SignedIn).stale })
        assertTrue(api.sent.isEmpty())
        world.auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        assertEquals("anna" to false, world.session.run { name to (state.value as SessionState.SignedIn).stale })
    }

    @Test
    fun `offline on a new phone it says so and goes on trying`() = runTest {
        me = { throw noNetwork() }
        val world = World(this, FakeAuth())
        val state = world.session.state.value as SessionState.Connecting
        assertEquals(FakeAuth.ANNA to "network", state.userId to state.error?.code)
        advanceTimeBy(2_001)
        assertEquals(2, api.sent.size)
        phone.online.value = false
        runCurrent()
        me = { meOf("anna") }
        phone.online.value = true
        runCurrent()
        assertEquals("anna", world.session.name)
    }

    @Test
    fun `nothing is asked while no screen is visible`() = runTest {
        me = { throw noNetwork() }
        World(this, FakeAuth())
        phone.foreground.value = false
        advanceTimeBy(300_000)
        assertEquals(1, api.sent.size)
        phone.foreground.value = true
        runCurrent()
        assertEquals(2, api.sent.size)
    }

    @Test
    fun `an address that is not confirmed is shown, a person Clerk does not know is signed out`() = runTest {
        me = { throw failure(502, "upstream_unavailable", """{"kind":"unverified_email"}""") }
        val world = World(this, FakeAuth())
        assertEquals("unverified_email", (world.session.state.value as SessionState.Connecting).error?.detail("kind"))
        assertEquals(0, world.auth.signedOut)
        me = { throw failure(502, "upstream_unavailable", """{"kind":"clerk_user_missing"}""") }
        world.session.refresh()
        runCurrent()
        assertEquals(1, world.auth.signedOut)
        assertEquals(SessionState.SignedOut, world.session.state.value)
    }

    @Test
    fun `a closed account is signed out once and its work is kept`() = runTest {
        val world = World(this, FakeAuth())
        OutboxFile(file).put(FakeAuth.ANNA, OutboxEntry("a1", OutboxEntry.STREAM_TRAINING, json("{}"), 1))
        me = { throw failure(401, "unauthorized") }
        world.session.refresh()
        advanceTimeBy(60_000)
        assertEquals(1, world.auth.signedOut)
        assertEquals(1, OutboxFile(file).count(FakeAuth.ANNA))
    }

    @Test
    fun `a refused call elsewhere asks me again, me itself does not`() = runTest {
        val world = World(this, FakeAuth())
        signals.report("/api/home", ApiError("subscription_required", status = 402))
        runCurrent()
        assertEquals(2, api.sentTo("/api/me").size)
        signals.report("/api/me", ApiError("unauthorized", status = 401))
        signals.report("/api/home", ApiError("not_found", status = 404))
        runCurrent()
        assertEquals(2, api.sentTo("/api/me").size)
        world.session.onEntitlement(Entitlement(member = true))
        assertEquals(true, world.session.state.value.entitlement?.member)
        assertEquals("anna", world.session.name)
    }

    @Test
    fun `a sign-out does every step in order, also when they fail`() = runTest {
        lateinit var world: World
        val steps = setOf<SignOutStep>(
            SignOutStep { throw IllegalStateException("socket") },
            SignOutStep {
                log += "step after ${currentTime - signOutAt} ms, session ${world.auth.user.value}"
                kotlinx.coroutines.awaitCancellation()
            },
        )
        world = World(this, FakeAuth(), steps)
        world.push.onToken("t1")
        world.preferences.update { it.copy(sound = it.sound.copy(volume = 5)) }
        runCurrent()
        assertEquals(1, api.sentTo("/api/me/push-devices").size)
        api.answer = {
            log += "${it.method} ${it.path}"
            if (it.path == "/api/train/attempts") kotlinx.coroutines.awaitCancellation()
            throw noNetwork()
        }
        OutboxFile(file).put(FakeAuth.ANNA, OutboxEntry("a1", OutboxEntry.STREAM_TRAINING, json("{}"), 1))
        log.clear()
        signOutAt = currentTime
        world.session.signOut()
        assertEquals(
            listOf("DELETE /api/me/push-devices", "POST /api/train/attempts", "step after 3000 ms, session Known(id=user_anna)"),
            log.filter { "PATCH" !in it }.take(3),
        )
        assertEquals("Once before the session ends and once after", 2, api.cleared)
        assertEquals(0, OutboxFile(file).count(FakeAuth.ANNA))
        assertEquals(60, world.preferences.preferences.value.sound.volume)
        assertEquals("reset", analytics.calls.last())
        assertEquals(1, world.auth.signedOut)
        runCurrent()
        assertEquals(SessionState.SignedOut, world.session.state.value)
        assertNull(world.session.token())
    }

    @Test
    fun `what a screen still loads during the sign-out is gone too`() = runTest {
        lateinit var world: World
        world = World(this, FakeAuth(), setOf(SignOutStep {
            // After the first cleaning, while the session still works.
            if (world.auth.user.value is AuthUser.Known) launch {
                api.saved["/api/me"] = meOf("anna")
                world.preferences.refresh()
            }
        }))
        val accounts = world.accounts
        api.answer = { if (it.path == "/api/me/preferences") json("""{"prefs":{},"version":4}""") else throw noNetwork() }
        world.session.signOut()
        assertEquals(SessionState.SignedOut, world.session.state.value)
        assertTrue(api.saved.isEmpty())
        assertNull(accounts.read(FakeAuth.ANNA))
    }

    @Test
    fun `a session that ends by itself leaves nothing either`() = runTest {
        val world = World(this, FakeAuth())
        api.saved["/api/me"] = meOf("anna")
        world.accounts.write(FakeAuth.ANNA, "{}")
        world.auth.user.value = AuthUser.None
        runCurrent()
        assertEquals(SessionState.SignedOut, world.session.state.value)
        assertTrue(api.saved.isEmpty())
        assertNull(world.accounts.read(FakeAuth.ANNA))
    }

    @Test
    fun `a session that ends by itself is told, a sign-out is not`() = runTest {
        val world = World(this, FakeAuth())
        world.session.signOut()
        assertNull(world.session.ended.value)

        world.auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        world.auth.user.value = AuthUser.None
        runCurrent()
        assertEquals(SessionState.SignedOut to SessionEnd("ref-anna"), world.session.run { state.value to ended.value })
        world.session.forgetEnd()
        assertNull(world.session.ended.value)

        world.auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        me = { throw failure(401, "unauthorized") }
        world.session.refresh()
        runCurrent()
        assertEquals("The server refused it", SessionEnd("ref-anna"), world.session.ended.value)
        me = { meOf("ben") }
        world.auth.user.value = AuthUser.Known(FakeAuth.BEN)
        runCurrent()
        assertNull(world.session.ended.value)
    }

    @Test
    fun `a start after the session has ended says so`() = runTest {
        api.saved["/api/me"] = meOf("saved")
        val world = World(this, FakeAuth(AuthUser.Loading(FakeAuth.ANNA)))
        world.auth.user.value = AuthUser.None
        runCurrent()
        assertEquals(SessionEnd("ref-saved"), world.session.ended.value)
    }

    @Test
    fun `push is on when the server has this phone`() = runTest {
        val world = World(this, FakeAuth())
        world.preferences.updateDevice { it.copy(pushOff = true) }
        assertNull("No token", world.push.turnOn())
        token = "t1"
        api.answer = { json("""{"id":"d1","nextReminderAt":"2026-12-24T19:00:00.000Z"}""") }
        assertEquals(PushOn("2026-12-24T19:00:00.000Z"), world.push.turnOn())
        assertEquals("Also when it was on already", PushOn("2026-12-24T19:00:00.000Z"), world.push.turnOn())
        assertEquals(PushAllowance.Allowed, world.push.allowance())
        api.answer = { throw failure(503, "not_configured") }
        assertNull(world.push.turnOn())
        mayPush = false
        assertEquals(PushAllowance.Unasked, world.push.allowance())
        world.push.systemHasAsked()
        assertEquals(PushAllowance.Blocked, world.push.allowance())
    }

    @Test
    fun `a push is only for the person this phone is registered for`() = runTest {
        val world = World(this, FakeAuth())
        assertEquals(false, world.push.mayShow())
        world.push.onToken("t1")
        runCurrent()
        assertEquals(true, world.push.mayShow())
        // Signed out without a network: the server still sends to this phone.
        api.answer = { throw noNetwork() }
        world.session.signOut()
        assertEquals(false, world.push.mayShow())
        world.auth.user.value = AuthUser.Known(FakeAuth.BEN)
        runCurrent()
        assertEquals(false, world.push.mayShow())
    }

    @Test
    fun `the socket changes the numbers of the shell`() = runTest {
        val world = World(this, FakeAuth())
        world.session.onBadges { it.copy(bankDue = 7) }
        world.session.onBadges { it.copy(weaknessReady = true) }
        assertEquals(7 to true, world.session.state.value.me?.badges?.run { bankDue to weaknessReady })
        assertEquals("anna", world.session.name)
    }

    private var signOutAt = 0L

    @Test
    fun `another account never sees the first one`() = runTest {
        val world = World(this, FakeAuth())
        assertEquals("anna", world.session.name)
        me = { throw noNetwork() }
        world.auth.user.value = AuthUser.Known(FakeAuth.BEN)
        runCurrent()
        assertEquals(FakeAuth.BEN, (world.session.state.value as SessionState.Connecting).userId)
    }

    @Test
    fun `a phone is registered once per account, token and version, and never against the wishes of the person`() = runTest {
        val world = World(this, FakeAuth())
        val path = "/api/me/push-devices"
        world.push.update()
        assertTrue("Without a token there is nothing to say", api.sentTo(path).isEmpty())
        world.push.onToken("t1")
        runCurrent()
        world.push.update()
        assertEquals(1, api.sentTo(path).size)
        val device = api.sentTo(path).single().body.toString()
        assertTrue(device, Regex(""""deviceId":"[0-9a-f-]{36}"""").containsMatchIn(device) && """"token":"t1"""" in device && """"appVersion":"1.4.0"""" in device)
        world.push.onToken("t2")
        runCurrent()
        assertEquals(2, api.sentTo(path).size)
        world.preferences.updateDevice { it.copy(pushOff = true) }
        world.push.update()
        world.push.update()
        assertEquals("DELETE", api.sentTo(path).last().method.name)
        assertEquals(3, api.sentTo(path).size)

        world.preferences.updateDevice { it.copy(pushOff = false) }
        api.answer = { throw failure(503, "not_configured") }
        world.push.update()
        world.push.update()
        assertEquals("A refusal was asked for twice", 4, api.sentTo(path).size)
    }
}
