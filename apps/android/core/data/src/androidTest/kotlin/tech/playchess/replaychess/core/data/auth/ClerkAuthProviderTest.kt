package tech.playchess.replaychess.core.data.auth

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.http.HttpApiClient
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.store.InstallationFile
import tech.playchess.replaychess.core.data.store.TextStore

/**
 * The Clerk SDK on a phone, against the dev site. `scripts/live-check.mjs P --phone` runs [signIn] and then, in a new process,
 * [theSessionIsStillThere], and gives them a ticket and the publishable key.
 */
@RunWith(AndroidJUnit4::class)
class ClerkAuthProviderTest {
    private val arguments = InstrumentationRegistry.getArguments()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val config = AppConfig(
        siteOrigin = "https://replay-chess-dev-replaychess007-1069.vercel.app",
        socketOrigin = "",
        clerkPublishableKey = arguments.getString("rcClerkKey").orEmpty(),
        environment = "dev",
        versionName = "1.0.0",
        versionCode = 1,
        storePurchases = false,
    )

    private fun auth() = ClerkAuthProvider(context, config, InstallationFile(TextStore.open(context, InstallationFile.FILE, scope)), scope)

    private fun client(auth: AuthProvider) = HttpApiClient(
        siteOrigin = config.siteOrigin,
        clientHeader = "android/1.0.0 (1)",
        auth = auth,
        answers = AnswerStore(DataFile(context)),
        signals = ApiSignals(),
        network = { true },
        io = Dispatchers.IO,
    )

    private fun check(name: String, test: suspend () -> Unit) = runBlocking {
        withTimeout(TIMEOUT_MILLIS) { test() }
        Log.i("ReplayChess", "$name: done")
        Unit
    }

    @Test
    fun signIn() = check("signIn") {
        val ticket = arguments.getString("rcTicket")
        assumeTrue(!ticket.isNullOrEmpty())
        val auth = auth()
        assertNull(TicketSignIn(auth, scope).signIn(checkNotNull(ticket)))
        auth.user.first { it is AuthUser.Known }
        val first = auth.token()
        assertTrue(first.orEmpty().isNotEmpty())
        assertEquals("A token is kept until it is old", first, auth.token())
        // Two tokens of the same second are the same.
        Thread.sleep(1_100)
        assertNotEquals("After a 401 it is a new one", first, auth.token(forceRefresh = true))
        assertTrue(client(auth).send(MeApi.me()).data.user.ref.isNotEmpty())
    }

    @Test
    fun theSessionIsStillThere() = check("theSessionIsStillThere") {
        assumeTrue(arguments.getString("rcRestore") == "true")
        val auth = auth()
        assertTrue(auth.user.first { it !is AuthUser.Loading } is AuthUser.Known)
        assertTrue(client(auth).send(MeApi.me()).data.user.ref.isNotEmpty())
        auth.signOut()
        auth.user.first { it == AuthUser.None }
        assertNull(auth.token())
    }

    private companion object {
        const val TIMEOUT_MILLIS = 60_000L
    }
}
