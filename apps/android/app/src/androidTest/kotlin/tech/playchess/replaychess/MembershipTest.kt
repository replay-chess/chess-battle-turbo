package tech.playchess.replaychess

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The membership page of somebody who bought on the website, in the real app: what it says, and leaving. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class MembershipTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private fun wait(tag: String) = compose.waitUntilAtLeastOneExists(hasTestTag(tag), 15_000)

    private fun tap(tag: String) {
        wait(tag)
        compose.onNodeWithTag(tag).performScrollTo().performClick()
    }

    @Test
    fun aMembershipIsCancelledWithAReason() {
        ActivityScenario.launch<MainActivity>(fixtureStart("/settings/membership")).use {
            // Nothing is for sale to somebody who pays already.
            compose.onNodeWithTag("membership-main").assertDoesNotExist()
            tap("membership-other")
            tap("cancel-continue")
            wait("cancel-confirm")
            compose.onNodeWithTag("cancel-confirm").assertIsNotEnabled()
            tap("cancel-reason-unused")
            tap("cancel-confirm")
            tap("cancel-done")
            compose.waitUntilDoesNotExist(hasTestTag("cancel-title"), 5_000)
            compose.onNodeWithTag("membership-title").assertIsDisplayed()
        }
    }

    @Test
    fun backClosesTheQuestionAndKeepsTheMembership() {
        ActivityScenario.launch<MainActivity>(fixtureStart("/settings/membership")).use {
            tap("membership-other")
            wait("cancel-title")
            Espresso.pressBack()
            compose.waitUntilDoesNotExist(hasTestTag("cancel-title"), 5_000)
            compose.onNodeWithTag("membership-title").assertIsDisplayed()
        }
    }
}
