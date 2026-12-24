package tech.playchess.replaychess

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The tabs, back, links and the account sheet in the real activity. */
@RunWith(AndroidJUnit4::class)
class ShellTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private fun start(route: String? = null, test: (ActivityScenario<MainActivity>) -> Unit) {
        ActivityScenario.launch<MainActivity>(fixtureStart(route)).use(test)
    }

    private fun tab(name: String) = compose.onNode(hasText(name) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected))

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
        compose.onNodeWithText("Connected Accounts").assertDoesNotExist()
        compose.onNode(hasText("Settings") and isHeading()).assertIsDisplayed()
        back("Home").assertIsDisplayed()
    }

    @Test
    fun theStacksSurviveANewActivity() = start("/train/bank") { scenario ->
        scenario.recreate()
        back("Train").assertIsDisplayed()
        tab("Train").assertIsSelected()
    }
}
