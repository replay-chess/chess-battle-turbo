package tech.playchess.replaychess

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.launch.DebugParts
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Training against a running server: an answer that is given offline and one that is given just before the app goes to
 * the background both arrive, and the summary counts them. It needs the instrumentation arguments `rcTrain` (a sign-in
 * ticket of `scripts/native/rig`) and `rcServer` (`local` or `dev`), and is skipped without them.
 */
@RunWith(AndroidJUnit4::class)
class TrainLiveTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val options = InstrumentationRegistry.getArguments()
    private val services: AppServices by lazy { DebugParts.of(context).services() }
    private val automation get() = InstrumentationRegistry.getInstrumentation().uiAutomation

    @After
    fun connect() = airplaneMode(false)

    @Test
    fun answersArrive() {
        val ticket = options.getString("rcTrain")
        assumeTrue(ticket != null)
        val start = Intent(context, MainActivity::class.java).putExtra("rc_server", options.getString("rcServer")).putExtra("rc_route", "/train")
        ActivityScenario.launch<MainActivity>(Intent(start).putExtra("rc_ticket", ticket)).use { scenario ->
            see("hub-plan")
            shoot("hub")
            open("hub-weakness", "weakness-title", "weakness-headline")
            shoot("weakness")
            back("hub-plan")
            open("hub-bank", "bank-row")
            shoot("bank")
            back("hub-plan")

            see("hub-start").performClick()
            see("trainer-status")
            shoot("runner")
            grade("again")
            eventually("the first answer is with the server") { services.outbox.waiting.value == 0 }

            airplaneMode(true)
            eventually("the phone is offline") { !services.system.online.value }
            grade("hard")
            assertEquals(1, services.outbox.waiting.value, "An offline answer waits")
            see("trainer-hint")
            shoot("runner-offline")
            airplaneMode(false)
            eventually("the offline answer is with the server") { services.outbox.waiting.value == 0 }

            grade("again")
            scenario.moveToState(Lifecycle.State.CREATED)
            Thread.sleep(3_000)
            scenario.moveToState(Lifecycle.State.RESUMED)
            see("trainer-hint")
            eventually("the answer from before the background is with the server") { services.outbox.waiting.value == 0 }

            see("trainer-more").performClick()
            see(hasText("End Session")).performClick()
            see("summary-title")
            shoot("summary")
            see("summary-back").performClick()
            see("hub-plan")
            shoot("hub-after")
            val today = runBlocking { services.api.send(TrainApi.today()).data }
            say("the plan now: ${today.plan.done} of ${today.plan.total} done, ${today.allTraining.bank.due} due")

            tab("Home").performClick()
            see("home-greeting")
            shoot("home")

            airplaneMode(true)
            eventually("the phone is offline") { !services.system.online.value }
            tab("Train").performClick()
            see(hasText("Needs a Connection"))
            shoot("hub-offline")
            airplaneMode(false)
            eventually("the phone is online") { services.system.online.value }

            runBlocking { services.session.signOut() }
            assertEquals(SessionState.SignedOut, services.session.state.value)
            say("signed out")
        }
    }

    /** Shows the solution and grades it, which is an answer whatever the position is. */
    private fun grade(key: String) {
        see("trainer-more").performClick()
        see(hasText("Show Solution")).performClick()
        see("grade-$key").performScrollTo().performClick()
        see("trainer-hint")
    }

    private fun open(row: String, vararg expected: String) {
        see(row).performScrollTo().performClick()
        see(expected.map(::hasTestTag).reduce(SemanticsMatcher::or))
    }

    private fun back(expected: String) {
        see(hasContentDescription("Back to Train")).performClick()
        see(expected)
    }

    private fun see(what: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil("${what.description} is on the screen", 60_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() }
        return compose.onAllNodes(what).onFirst()
    }

    private fun see(tag: String) = see(hasTestTag(tag))

    private fun tab(name: String) = see(hasText(name) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected))

    private fun eventually(what: String, isTrue: () -> Boolean) {
        val end = System.currentTimeMillis() + 90_000
        while (!isTrue() && System.currentTimeMillis() < end) Thread.sleep(100)
        assertTrue(isTrue(), "Not so after 90 s: $what")
        say(what)
    }

    /** Reads to the end: the command is stopped when nobody listens. */
    private fun airplaneMode(on: Boolean) {
        val output = automation.executeShellCommand("cmd connectivity airplane-mode ${if (on) "enable" else "disable"}")
        ParcelFileDescriptor.AutoCloseInputStream(output).use { stream -> say("airplane mode $on ${stream.readBytes().decodeToString()}") }
    }

    private fun shoot(name: String) {
        val folder = File(context.getExternalFilesDir("shots"), options.getString("shots") ?: return)
        compose.waitForIdle()
        Thread.sleep(700)
        folder.mkdirs()
        File(folder, "$name.png").outputStream().use { check(automation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    /** `adb logcat -s RcTrain:I` shows these lines. Never put a position, an answer or a name into one. */
    private fun say(text: String) {
        Log.i("RcTrain", text)
    }
}
