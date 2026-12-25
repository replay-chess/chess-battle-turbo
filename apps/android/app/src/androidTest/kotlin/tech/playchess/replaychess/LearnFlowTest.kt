package tech.playchess.replaychess

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The ways through Learn with the recorded answers: a legend, an opening and its drill, a whole lesson, the search. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class LearnFlowTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private fun start(route: String, test: () -> Unit) =
        ActivityScenario.launch<MainActivity>(fixtureStart(route)).use { test() }

    private fun waitFor(what: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(what, TIMEOUT)

    private fun tap(tag: String) {
        waitFor(hasTestTag(tag))
        compose.onNodeWithTag(tag).performClick()
    }

    private fun type(tag: String, text: String) {
        waitFor(hasTestTag(tag))
        compose.onNode(hasSetTextAction() and (hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag)))).performTextInput(text)
    }

    @Test
    fun aLegendIsFoundAndLeadsToAPosition() = start("/legends") {
        type("legends-search", "morph")
        compose.waitUntilDoesNotExist(hasTestTag("legend-adolf-anderssen"), TIMEOUT)
        Espresso.closeSoftKeyboard()
        tap("legend-paul-morphy")
        waitFor(hasText("Play as Morphy"))
        waitFor(hasText("0\u00A0of\u00A01", substring = true))
        compose.onNodeWithTag("position-opera-game").performScrollTo().performClick()
        waitFor(hasText("Play This Position") or hasText("Play vs Bot"))
        compose.onNodeWithTag("position-play").assertIsDisplayed()
        compose.onNode(hasContentDescription("Back to", substring = true)).performClick()
        waitFor(hasText("Play as Morphy"))
    }

    @Test
    fun anOpeningIsFoundSteppedThroughAndDrilled() = start("/openings") {
        waitFor(hasTestTag("opening-sicilian-defense") or hasTestTag("opening-ruy-lopez"))
        type("openings-search", "italian")
        compose.waitUntilDoesNotExist(hasTestTag("opening-ruy-lopez"), TIMEOUT)
        Espresso.closeSoftKeyboard()
        tap("opening-italian-game")
        waitFor(hasText("Move 0 of 10"))
        compose.onNodeWithContentDescription("Next Move").performClick()
        compose.onNodeWithTag("opening-progress").assertTextContains("Move 1 of 10")
        compose.onNodeWithTag("opening-drill").performScrollTo().performClick()

        waitFor(hasTestTag("square-e2"))
        compose.onNodeWithTag("square-d2").performClick()
        compose.onNodeWithTag("square-d4").performClick()
        waitFor(hasText("isn’t the Italian", substring = true))
        // The wrong move goes back by itself. After each right one the other side answers.
        waitFor(hasContentDescription("d2, white", substring = true))
        for ((index, move) in listOf("e2e4", "g1f3", "f1c4", "c2c3", "d2d4").withIndex()) {
            waitFor(hasTestTag("drill-count") and hasText("Move ${index * 2} of 10"))
            waitFor(hasContentDescription("${move.take(2)}, white", substring = true))
            compose.onNodeWithTag("square-${move.take(2)}").performClick()
            compose.onNodeWithTag("square-${move.drop(2)}").performClick()
        }
        waitFor(hasText("In your review queue", substring = true))
        compose.onNodeWithText("1 wrong move · no hints").assertExists()
    }

    @Test
    fun aLessonIsPlayedToItsEnd() = start("/learn/lessons/shirov-bishop-h3") {
        waitFor(hasTestTag("lesson-show"))
        repeat(QUESTIONS) {
            waitFor(hasTestTag("lesson-show"))
            compose.onNodeWithTag("lesson-show").performScrollTo().performClick()
            // Watches on to the next question or to the end.
            while (compose.onAllNodes(hasTestTag("lesson-show") or hasTestTag("lesson-finish")).fetchSemanticsNodes().isEmpty()) {
                compose.onNodeWithTag("lesson-next").performClick()
                compose.waitForIdle()
            }
        }
        tap("lesson-finish")
        waitFor(hasText("Lesson complete"))
        compose.onNodeWithTag("complete-stars").assertExists()
        tap("complete-next")
    }

    @Test
    fun theSearchLeadsToALegend() = start("/search") {
        waitFor(hasTestTag("page-legends"))
        type("search-field", "morphy")
        waitFor(hasTestTag("hit-paul-morphy"))
        Espresso.closeSoftKeyboard()
        tap("hit-paul-morphy")
        waitFor(hasText("Play as Morphy"))
    }

    private companion object {
        const val TIMEOUT = 15_000L

        /** 47...Bh3 and 50...d4. */
        const val QUESTIONS = 2
    }
}
