package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.model.ConsentMethod
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.store.InstallationFile
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.FakePhone
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork
import tech.playchess.replaychess.core.data.testing.testConfig
import tech.playchess.replaychess.core.data.testing.textStore
import java.util.Optional

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class ConsentTest {
    private val auth = FakeAuth(AuthUser.None)
    private var account = "null"
    private val api = FakeApi { json("""{"consent":$account}""") }
    private val events = mutableListOf<String>()

    private val sink = object : AnalyticsSink {
        override fun track(name: String, properties: Map<String, Any?>) {
            events += name
        }

        override fun screen(path: String) {
            events += path
        }

        override fun identify(userRef: String) {
            events += "I am $userRef"
        }

        override fun reset() {
            events += "reset"
        }
    }

    private inner class World(scope: TestScope) {
        val preferences =
            AccountPreferences(api, auth, AccountFile(textStore(scope.backgroundScope)), DeviceFile(textStore(scope.backgroundScope)), scope.backgroundScope)
        val consent = AccountConsent(api, auth, preferences, InstallationFile(textStore(scope.backgroundScope)), scope.backgroundScope)
        val analytics = GatedAnalytics(Optional.of(sink), preferences, scope.backgroundScope)

        init {
            scope.runCurrent()
        }
    }

    private val puts get() = api.sent.filter { it.method == HttpMethod.PUT }.map { it.body!!.jsonObject }

    @Test
    fun `nothing leaves the app before a yes, and a no stops it at once`() = runTest {
        val world = World(this)
        world.analytics.identify("ref-1")
        world.analytics.track("early")
        world.analytics.screen("/")
        world.analytics.reset()
        world.analytics.identify("ref-1")
        assertTrue(events.isEmpty())
        assertNull(world.consent.analyticsAllowed.first())
        world.consent.choose(true, ConsentMethod.AcceptAll)
        runCurrent()
        world.analytics.track("allowed")
        assertEquals(listOf("I am ref-1", "allowed"), events)
        world.consent.choose(false, ConsentMethod.Reject)
        runCurrent()
        world.analytics.track("late")
        assertEquals("reset", events.last())
        assertEquals(false, world.consent.analyticsAllowed.first())
    }

    @Test
    fun `the proof has an anonymous id only while signed out`() = runTest {
        val world = World(this)
        world.consent.choose(true, ConsentMethod.AcceptAll)
        runCurrent()
        val first = puts.single()
        assertTrue("$first", Regex("[A-Za-z0-9_-]{16}").matches((first["anonId"] as JsonPrimitive).content))
        assertEquals(json("""{"v":1,"analytics":true,"replay":false,"marketing":false,"method":"accept_all","source":"app"}"""), first - "anonId")
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        world.consent.choose(false, ConsentMethod.Save)
        runCurrent()
        assertFalse("anonId" in puts.last())
    }

    @Test
    fun `the newer choice wins at the sign-in`() = runTest {
        val world = World(this)
        world.consent.choose(true, ConsentMethod.AcceptAll)
        runCurrent()
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        account = """{"analytics":false,"at":"2020-01-01T00:00:00.000Z"}"""
        world.consent.joinAccount()
        assertEquals(2, puts.size)
        assertTrue(world.preferences.device.value.analyticsAllowed)

        account = """{"analytics":false,"at":"${isoTime(System.currentTimeMillis() + 60_000)}"}"""
        world.consent.joinAccount()
        assertEquals(2, puts.size)
        assertFalse(world.preferences.device.value.analyticsAllowed)
    }

    @Test
    fun `a choice of another person on this phone does not go to this account`() = runTest {
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        val world = World(this)
        world.consent.choose(true, ConsentMethod.AcceptAll)
        runCurrent()
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        world.consent.joinAccount()
        assertEquals("Only Anna's own answer", 1, puts.size)
        assertTrue("The phone keeps it", world.preferences.device.value.analyticsAllowed)
    }

    @Test
    fun `an answer that could not be sent goes up later`() = runTest {
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        val world = World(this)
        val plain = api.answer
        api.answer = { throw noNetwork() }
        world.consent.choose(true, ConsentMethod.AcceptAll)
        runCurrent()
        assertFalse("Home still waits", world.consent.isAccountRead.value)
        world.consent.joinAccount()
        assertTrue("Also without an answer", world.consent.isAccountRead.value)
        api.answer = plain
        world.consent.joinAccount()
        assertEquals(2, puts.size)
        world.consent.joinAccount()
        assertEquals(2, puts.size)
    }

    @Test
    fun `versions and notices`() = runTest {
        assertTrue(ServerStatus.isOlder("1.4.0", "1.10"))
        assertFalse(ServerStatus.isOlder("1.4.0", "1.4"))
        assertFalse(ServerStatus.isOlder("2.0-staging", "1.9.9"))
        assertFalse(ServerStatus.isOlder("dev", "9"))
        assertFalse(ServerStatus.isOlder("1.0", null))

        val signals = ApiSignals()
        val answers = ArrayDeque(
            listOf(
                """{"notice":{"id":"n1","mode":"active","startsAt":"a","endsAt":"b","affects":["all"]},"clients":{"android":{"min":"1.5.0","storeUrl":"s"}}}""",
                """{"notice":null,"clients":{"android":{"min":"1.0.0"}}}""",
            ),
        )
        val status = ServerStatus(FakeApi { json(answers.removeFirst()) }, testConfig, FakePhone(), signals, backgroundScope)
        status.refresh()
        assertEquals(true, status.notice.value?.closesApp)
        assertEquals(UpdateRequired("1.5.0", "s"), status.updateRequired.value)
        status.refreshIfOlderThan(60_000)
        assertEquals(1, answers.size)
        status.refresh()
        assertNull(status.notice.value)
        assertNull(status.updateRequired.value)
    }
}
