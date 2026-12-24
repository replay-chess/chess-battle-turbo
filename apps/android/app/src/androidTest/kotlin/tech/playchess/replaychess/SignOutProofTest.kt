package tech.playchess.replaychess

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.launch.DebugParts
import tech.playchess.replaychess.push.PushMessage
import tech.playchess.replaychess.push.PushService
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * One person signs in, uses every service and signs out; another one signs in. Nothing of the first may be left on the phone.
 * It needs a running server and two sign-in tickets: `scripts/sign-out-proof.sh`. Without them it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class SignOutProofTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val options = InstrumentationRegistry.getArguments()
    private val parts = DebugParts.of(context)
    private val services: AppServices by lazy { parts.services() }

    @Test
    fun nothingOfTheFirstPersonIsLeft() {
        val (first, second) = listOf("rcFirst", "rcSecond").map { options.getString(it) }
        assumeTrue(first != null && second != null)
        val start = Intent(context, MainActivity::class.java).putExtra("rc_server", options.getString("rcServer"))
        ActivityScenario.launch<MainActivity>(Intent(start).putExtra("rc_ticket", first)).use { scenario ->
            runBlocking {
                val me = signedIn("first person")
                val traces = tracesOf(me, checkNotNull(parts.auth().user.value.accountId))
                val home = services.api.send(MeApi.home()).data
                say("GET /api/home answered ${home.toString().length} characters")
                eventually("the socket") { services.realtime.status.value == RealtimeStatus.Live }
                say("the socket is live, clock offset ${services.clock.offsetMillis.value} ms")
                val line = services.engine.hold().use {
                    services.engine.search(EngineRequest(START, listOf("e2e4"), timeLimitMillis = 500)).first()
                }
                say("the engine plays ${line.uci}, depth ${line.depth}")
                leaveTraces()
                val before = search(traces)
                say("before the sign-out: ${before.ifEmpty { listOf("nothing") }}")
                assertTrue(before.isNotEmpty(), "The search finds nothing even while the person is here")

                services.session.signOut()
                assertEquals(SessionState.SignedOut, services.session.state.value)
                assertEquals(RealtimeStatus.Idle, services.realtime.status.value)
                // Whatever was still on its way has time to arrive.
                delay(3_000)
                assertEquals(emptyList(), search(traces), "Left on the phone after the sign-out")
                assertEquals(0, context.getSystemService(NotificationManager::class.java).activeNotifications.size)
                assertEquals(0, pictures().size)
                assertEquals(null, services.api.cached(MeApi.me()))
                say("Clerk keeps: ${clerkValues().filterValues(String::isNotEmpty).mapValues { it.value.length }}")
                say("after the sign-out: nothing. Files: ${files().map { it.relativeTo(context.dataDir).path }}")

                scenario.onActivity { it.startActivity(Intent(start).putExtra("rc_ticket", second)) }
                val other = signedIn("second person")
                assertNotEquals(me.user.ref, other.user.ref)
                eventually("the socket of the second person") { services.realtime.status.value == RealtimeStatus.Live }
                assertEquals(emptyList(), search(traces), "Left on the phone while the second person is here")
                say("the second person sees nothing of the first")
                services.session.signOut()
            }
        }
    }

    private suspend fun signedIn(who: String): MeData = withTimeout(90_000) {
        services.session.state.first { it is SessionState.SignedIn && !it.stale } as SessionState.SignedIn
    }.me.also { say("$who: GET /api/me answered, onboarded ${it.user.onboarded}, member ${it.entitlement.entitled}") }

    /** What a day with the app leaves behind: a picture, a notification, changed settings, saved answers. */
    private suspend fun leaveTraces() {
        val image = ImageRequest.Builder(context).data("${options.getString("rcPicture")}").build()
        assertTrue(SingletonImageLoader.get(context).execute(image) is SuccessResult, "The picture did not load")
        eventually("the picture on the disk") { pictures().isNotEmpty() }
        PushService.show(context, PushMessage("ntf_1", "TEST", "/train/bank", "sig", "For the first person", "", "test"))
        services.prefs.refresh()
        assertNotNull(services.api.cached(MeApi.me()))
        delay(1_000)
    }

    private fun tracesOf(me: MeData, account: String): Map<String, String> = mapOf(
        "Clerk id" to account,
        "reference" to me.user.ref,
        "member code" to me.user.code,
        "email" to me.user.email,
        "name" to me.user.name,
        "store token" to me.user.storeToken.orEmpty(),
    ).filterValues { it.length > 3 }

    /** `file: what`, for every trace in every file of the app. */
    private fun search(traces: Map<String, String>): List<String> = files().flatMap { file ->
        val text = file.readBytes().toString(Charsets.ISO_8859_1)
        traces.filterValues { it.toByteArray().toString(Charsets.ISO_8859_1) in text || it in file.name }.keys
            .map { "${file.relativeTo(context.dataDir).path}: $it" }
    } + clerkValues().flatMap { (key, value) -> traces.filterValues { it in value }.keys.map { "Clerk's $key: $it" } }

    /** The SDK of Clerk encrypts what it keeps, so the search above cannot read it. Only the SDK itself can. */
    private fun clerkValues(): Map<String, String> {
        val helper = Class.forName("com.clerk.api.storage.StorageHelper")
        val load = helper.methods.first { it.name.startsWith("loadValue") }
        return checkNotNull(load.parameterTypes.single().enumConstants).associate { key ->
            "$key" to (load.invoke(helper.getField("INSTANCE").get(null), key) as String?).orEmpty()
        }
    }

    private fun files(): List<File> = context.dataDir.walkTopDown()
        .onEnter { it.name != "code_cache" && it.name != "lib" }.filter(File::isFile).toList()

    private fun pictures(): List<File> = checkNotNull(SingletonImageLoader.get(context).diskCache).directory.toFile()
        .walkTopDown().filter { it.isFile && it.name != "journal" }.toList()

    private suspend fun eventually(what: String, isTrue: () -> Boolean) {
        withTimeout(60_000) { while (!isTrue()) delay(100) }
        say(what)
    }

    /** `scripts/sign-out-proof.sh` prints these lines. Never put a token or an address of a person into one. */
    private fun say(text: String) {
        Log.i("RcProof", text)
    }

    private companion object {
        const val START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    }
}
