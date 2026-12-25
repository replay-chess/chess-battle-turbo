package tech.playchess.replaychess.core.data.live

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.EndpointSamples
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.http.HttpApiClient
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.testing.application

/** The real client against the dev site. It runs only through `scripts/live-check.mjs`, which gives it the tokens. */
@RunWith(RobolectricTestRunner::class)
class DevServerTest {
    private val tokens = System.getenv("RC_LIVE_TOKENS").orEmpty()

    private inner class SessionAuth : AuthProvider {
        override val user = MutableStateFlow<AuthUser>(AuthUser.Known("live"))
        private var token: Pair<String, Long>? = null

        override suspend fun token(forceRefresh: Boolean): String? {
            token?.takeIf { !forceRefresh && System.nanoTime() - it.second < TOKEN_NANOS }?.let { return it.first }
            return OkHttpClient().newCall(Request.Builder().url(tokens).build()).execute()
                .use { answer -> answer.body.string().takeIf { answer.isSuccessful } }
                .also { fresh -> token = fresh?.let { it to System.nanoTime() } }
        }

        override suspend fun signOut() = Unit

        override fun retry() = Unit
    }

    private val client by lazy {
        HttpApiClient(
            siteOrigin = "https://replay-chess-dev-replaychess007-1069.vercel.app",
            clientHeader = "android/1.0.0 (1)",
            auth = SessionAuth(),
            answers = AnswerStore(DataFile(application)),
            signals = ApiSignals(),
            network = { true },
            io = Dispatchers.IO,
        )
    }

    @Before
    fun onlyWithTokens() = assumeTrue(tokens.isNotEmpty())

    @Test
    fun `the member, home, and a preference there and back`() = runBlocking {
        val me = client.send(MeApi.me()).data
        assertTrue(me.user.ref.isNotEmpty())
        assertNotNull("The second answer comes from the memory of the phone", client.send(MeApi.me()).savedAt)
        val home = client.send(MeApi.home()).data
        println("GET /api/me: 200, onboarded ${me.user.onboarded}. GET /api/home: 200, ${home.recent.size} recent games")

        val before = client.send(MeApi.preferences()).data
        val old = before.prefs.sound.lowTimeTick
        fun change(value: Boolean) = buildJsonObject { putJsonObject("sound") { put("lowTimeTick", value) } }
        val changed = client.send(MeApi.savePreferences(change(!old), before.version)).data
        val restored = client.send(MeApi.savePreferences(change(old), changed.version)).data
        assertEquals(!old, changed.prefs.sound.lowTimeTick)
        assertEquals(before.prefs, restored.prefs)
        assertEquals(before.prefs, client.send(MeApi.preferences()).data.prefs)
        println("PATCH /api/me/preferences: sound.lowTimeTick $old, ${!old}, $old; version ${before.version} to ${restored.version}")
    }

    /** Reads every address without a name in it. What dev does not have yet answers with 404, or 405 for a new method. */
    @Test
    fun `the answers of the dev site can be read`() = runBlocking {
        val problems = mutableListOf<String>()
        // The cursors and versions of the samples are made up.
        val requests = EndpointSamples.all.filter { it.method == HttpMethod.GET && it.path in WITHOUT_NAMES }
            .map { request -> request.copy(query = request.query.filter { (name, _) -> name != "cursor" && name != "v" }) }
        for (request in requests.distinctBy { it.path }) {
            val error: ApiError? = try {
                client.send(request)
                null
            } catch (e: ApiException) {
                e.error
            }
            println("GET ${request.path}: ${error?.let { "${it.status} ${it.code}" } ?: "200"}")
            if (error != null && (error.code == ApiErrorCode.CONTRACT_MISMATCH || error.status !in listOf(404, 405, 409))) problems += "${request.path}: $error"
        }
        assertEquals(emptyList<String>(), problems)
    }

    private companion object {
        const val TOKEN_NANOS = 40_000_000_000L

        val WITHOUT_NAMES = setOf(
            "/api/system/notice", "/api/health", "/api/me", "/api/home", "/api/me/badges", "/api/me/preferences", "/api/consent",
            "/api/accounts", "/api/import/status", "/api/play/hub", "/api/train/today", "/api/train/bank", "/api/train/themes",
            "/api/train/prefs", "/api/train/weakness", "/api/coach/suggestions", "/api/learn/progress", "/api/catalog/lessons",
            "/api/legends", "/api/openings", "/api/openings/index", "/api/positions", "/api/me/games", "/api/me/tournaments",
            "/api/tournaments", "/api/me/profile/overview", "/api/me/milestones", "/api/me/profile", "/api/me/blocks",
            "/api/me/push-subscriptions", "/api/me/export", "/api/me/deletion-preview", "/api/billing/membership",
            "/api/billing/details", "/api/help",
        )
    }
}
