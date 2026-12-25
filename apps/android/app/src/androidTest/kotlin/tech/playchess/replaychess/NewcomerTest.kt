package tech.playchess.replaychess

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.launch.DebugParts
import kotlin.test.assertTrue

/**
 * A new person in the real app: signs up with a code, links an account, picks level and goals, buys the trial and lands on
 * Home. It needs the scenario `new-user`, and the first start of the process decides about that, so it runs by itself:
 * `adb shell am instrument -w -e rcNewcomer true -e class tech.playchess.replaychess.NewcomerTest …`. Otherwise it is skipped.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class NewcomerTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Before
    fun alone() = assumeTrue(InstrumentationRegistry.getArguments().getString("rcNewcomer") == "true")

    private fun wait(tag: String) = compose.waitUntilAtLeastOneExists(hasTestTag(tag), 20_000)

    private fun tap(tag: String, scroll: Boolean = false) {
        wait(tag)
        val node = compose.onNodeWithTag(tag)
        (if (scroll) node.performScrollTo() else node).performClick()
    }

    private fun type(tag: String, text: String) {
        wait(tag)
        compose.onNodeWithTag(tag).performTextInput(text)
    }

    @Test
    fun fromTheWelcomePageToHome() {
        val start = fixtureStart().putExtra("rc_fixtures", "new-user").putExtra("rc_store", "buys")
        ActivityScenario.launch<MainActivity>(start).use {
            // The scenario starts signed in: out first.
            wait("onboarding-next")
            compose.onNodeWithText("Sign Out").performClick()
            compose.onNode(hasText("Sign Out") and hasAnyAncestor(isDialog())).performClick()

            tap("welcome-signup")
            type("auth-email", "new@example.com")
            type("auth-password", "a password of my own")
            tap("auth-submit", scroll = true)
            // A wrong code first.
            type("auth-code", "111111")
            compose.waitUntilAtLeastOneExists(hasText("That code doesn’t match", substring = true), 10_000)
            compose.onNodeWithTag("auth-code").performTextReplacement("424242")

            wait("onboarding-next")
            tap("onboarding-next")
            type("link-username", "knightowl_88")
            tap("link-lookup", scroll = true)
            wait("link-found")
            tap("onboarding-next")
            wait("confirm-profile")
            tap("onboarding-next")
            wait("level-r800_1200")
            tap("onboarding-next")
            wait("goal-stop_blundering")
            tap("onboarding-next")
            wait("plan-buy")
            compose.onNodeWithTag("plan-buy").assertTextContains("Start 7-Day Free Trial").performClick()
            wait("done-legend")
            compose.waitUntilAtLeastOneExists(hasText("Go to Home"), 20_000)
            tap("onboarding-next")
            compose.waitUntilAtLeastOneExists(hasText("Train"), 20_000)
            val me = DebugParts.of(ApplicationProvider.getApplicationContext()).services().session.state.value.me
            assertTrue(me != null && me.user.onboarded && me.entitlement.entitled)
        }
    }
}
