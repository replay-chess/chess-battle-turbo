package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.http.HttpApiClient
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.store.InstallationFile
import tech.playchess.replaychess.core.data.store.OutboxFile
import tech.playchess.replaychess.core.data.testing.FakeAnalytics
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.FakePhone
import tech.playchess.replaychess.core.data.testing.application
import tech.playchess.replaychess.core.data.testing.testConfig
import tech.playchess.replaychess.core.data.testing.textStore
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

/**
 * Anna asks for something and signs out before the answer is there. Ben signs in. The answer must not be written anywhere: not
 * for Anna, who left, and not for Ben. With the real client, the real files and a server that answers late.
 */
@RunWith(RobolectricTestRunner::class)
class SignOutRaceTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val release = CountDownLatch(1)
    private val held = AtomicInteger()

    /** Paths that wait, for Anna only. */
    @Volatile
    private var slow = emptySet<String>()

    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val name = if (request.headers["Authorization"].orEmpty().endsWith(FakeAuth.ANNA)) "anna" else "ben"
                if (name == "anna" && request.target in slow) {
                    held.incrementAndGet()
                    release.await()
                }
                val data = when (request.target) {
                    "/api/me" -> """{"user":{"ref":"ref-$name","name":"$name"},"entitlement":{"state":"none"}}"""
                    "/api/me/preferences" -> """{"prefs":{"sound":{"volume":${if (name == "anna") 11 else 22}}},"version":4}"""
                    else -> "{}"
                }
                return MockResponse.Builder().body("""{"data":$data}""").addHeader("ETag", "\"$name\"").build()
            }
        }
    }
    private val auth = FakeAuth()
    private val analytics = FakeAnalytics()
    private lateinit var file: DataFile

    @Before
    fun start() {
        server.start()
        file = DataFile(application)
    }

    @After
    fun stop() {
        release.countDown()
        scope.cancel()
        server.close()
        file.close()
    }

    @Test
    fun `an answer on its way during the sign-out is written for nobody`() = runBlocking {
        val answers = AnswerStore(file)
        val client = HttpApiClient(
            server.url("/").toString(), "android/1.4.0 (7)", auth, answers, ApiSignals(), { true }, Dispatchers.IO,
        )
        val accounts = textStore(scope)
        val preferences = AccountPreferences(client, auth, AccountFile(accounts), DeviceFile(textStore(scope)), scope)
        val outbox = AccountOutbox(client, auth, OutboxFile(file), { }, scope, Dispatchers.IO)
        val push = PushRegistrar(client, auth, InstallationFile(textStore(scope)), preferences, PushPermission("app") { true }, testConfig, scope)
        val session = AccountSession(client, auth, ApiSignals(), FakePhone(), preferences, outbox, push, analytics, emptySet(), scope)
        session.signedInAs("anna")
        preferences.refresh()
        assertEquals(11, preferences.preferences.value.sound.volume)
        assertTrue(rows().isNotEmpty())

        slow = setOf("/api/me", "/api/me/preferences", "/api/home")
        val late = listOf(
            async(Dispatchers.IO) { runCatching { session.refresh() } },
            async(Dispatchers.IO) { runCatching { preferences.refresh() } },
            async(Dispatchers.IO) { runCatching { client.send(MeApi.home()) } },
        )
        withTimeout(10_000) { while (held.get() < 3) delay(5) }
        session.signOut()
        assertEquals(emptyList<String>(), rows())
        assertNull(accounts.read(FakeAuth.ANNA))

        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        session.signedInAs("ben")
        preferences.refresh()
        release.countDown()
        late.forEach { it.await() }
        // Whatever a late answer starts has time to do its harm.
        delay(300)

        assertEquals("Only Ben, and only what he asked for", listOf("${FakeAuth.BEN} /api/me", "${FakeAuth.BEN} /api/me/preferences"), rows())
        assertTrue("anna" !in checkNotNull(answers.read(FakeAuth.BEN, "/api/me")).body)
        assertNull(accounts.read(FakeAuth.ANNA))
        assertTrue("11" !in accounts.read(FakeAuth.BEN).orEmpty())
        assertEquals(22, preferences.preferences.value.sound.volume)
        assertEquals("ben", session.state.value.me?.user?.name)
        assertEquals(listOf("identify ref-anna", "reset", "identify ref-ben"), analytics.calls.distinct())
    }

    private suspend fun SessionStore.signedInAs(name: String) = withTimeout(10_000) { state.first { it.me?.user?.name == name } }

    private fun rows(): List<String> = file.readableDatabase.rawQuery("SELECT owner, address FROM answer ORDER BY owner, address", null).use {
        buildList { while (it.moveToNext()) add("${it.getString(0)} ${it.getString(1)}") }
    }
}
