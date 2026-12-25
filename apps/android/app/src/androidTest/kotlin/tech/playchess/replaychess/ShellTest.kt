package tech.playchess.replaychess

import android.Manifest
import android.content.pm.ActivityInfo
import android.os.SystemClock
import android.view.KeyEvent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.shell.ShellViewModel

/** The tabs, back, links and the account sheet in the real activity. */
@RunWith(AndroidJUnit4::class)
class ShellTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private fun start(route: String? = null, test: (ActivityScenario<MainActivity>) -> Unit) {
        ActivityScenario.launch<MainActivity>(fixtureStart(route)).use(test)
    }

    private fun tab(name: String) = 
        compose.onNode(hasContentDescription(name, substring = true) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected))

    private fun back(name: String) = compose.onNode(hasContentDescription("Back to $name"))

    @Test
    fun tabsKeepTheirPlaceAndBackEndsOnHome() = start("/train/bank") {
        tab("Train").assertIsSelected()
        back("Train").assertIsDisplayed()
        tab("Learn").performClick()
        tab("Learn").assertIsSelected()
        tab("Train").performClick()
        back("Train").assertIsDisplayed().performClick()
        back("Train").assertDoesNotExist()
        Espresso.pressBack()
        tab("Home").assertIsSelected()
    }

    @Test
    fun aGameCoversTheTabs() = start("/game/cmdh0abcdefghijklmnopqrst") {
        tab("Home").assertDoesNotExist()
        Espresso.pressBack()
        tab("Home").assertIsDisplayed()
    }

    @Test
    fun theAccountSheetOpensAScreenAndCloses() = start {
        compose.onNodeWithContentDescription("Account").performClick()
        compose.onNodeWithText("Settings").assertIsDisplayed().performClick()
        // The sheet is a window of its own.
        compose.onAllNodes(isRoot()).assertCountEquals(1)
        compose.onNode(hasText("Settings") and isHeading()).assertIsDisplayed()
        back("Home").assertIsDisplayed()
    }

    @Test
    fun theStacksSurviveANewActivity() = start("/train/bank") { scenario ->
        scenario.recreate()
        back("Train").assertIsDisplayed()
        tab("Train").assertIsSelected()
    }

    /** The window turns without a new activity, so what is on the screen has to take the new bars. */
    @Test
    fun aWideWindowGetsTheRail() = start { scenario ->
        compose.onAllNodesWithContentDescription("Account").assertCountEquals(1)
        compose.onNodeWithContentDescription("ReplayChess home").assertDoesNotExist()
        scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("ReplayChess home").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithContentDescription("Account").assertCountEquals(1)
        tab("Home").assertIsSelected()
        scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("ReplayChess home").fetchSemanticsNodes().isEmpty() }
        compose.onAllNodesWithContentDescription("Account").assertCountEquals(1)
    }

    @Test
    fun aKeyboardReachesTheTabs() = start {
        tab("Home").assertIsSelected()
        press(KeyEvent.KEYCODE_4)
        tab("Learn").assertIsSelected()
        press(KeyEvent.KEYCODE_COMMA)
        compose.onNode(hasText("Settings") and isHeading()).assertIsDisplayed()
        tab("Learn").assertIsSelected()
    }

    @Test
    fun theDeadLinkPageLeadsOn() = start("/train/nothing/here") {
        compose.onNodeWithText("Page Not Found").assertIsDisplayed()
        compose.onNodeWithText("Mistake Bank").performClick()
        compose.onNodeWithText("Page Not Found").assertDoesNotExist()
        compose.onNode(hasText("Mistake Bank") and isHeading()).assertIsDisplayed()
    }

    /** The permission is given here, so the system has nothing to ask and the switch goes through at once. */
    @Test
    fun remindersAreSwitchedOn() = start { scenario ->
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .grantRuntimePermission(BuildConfig.APPLICATION_ID, Manifest.permission.POST_NOTIFICATIONS)
        scenario.onActivity {
            ViewModelProvider(it)[ShellViewModel::class.java].navigator.present(AppRoute.NotificationPrompt(NotificationEntry.Settings))
        }
        compose.onNodeWithText("Get a Nudge When Mistakes Are Due").assertIsDisplayed()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithText("Turn On").performScrollTo().performClick()
        val toast = compose.onAllNodesWithText("Reminders are on.", substring = true)
        repeat(200) {
            if (toast.fetchSemanticsNodes().isNotEmpty()) return@repeat
            Thread.sleep(50)
            compose.mainClock.advanceTimeBy(50)
        }
        toast.onFirst().assertExists()
        compose.mainClock.autoAdvance = true
        compose.onNodeWithText("Get a Nudge When Mistakes Are Due").assertDoesNotExist()
    }

    private fun press(keyCode: Int) {
        val now = SystemClock.uptimeMillis()
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            InstrumentationRegistry.getInstrumentation()
                .sendKeySync(KeyEvent(now, now, action, keyCode, 0, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON))
        }
    }
}
