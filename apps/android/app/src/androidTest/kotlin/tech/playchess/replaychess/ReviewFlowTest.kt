package tech.playchess.replaychess

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** From My Games through a review to its end, and a question to the coach. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class ReviewFlowTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private fun start(route: String, test: () -> Unit) = ActivityScenario.launch<MainActivity>(fixtureStart(route)).use { test() }

    private fun tap(what: SemanticsMatcher) {
        compose.waitUntilAtLeastOneExists(what, WAIT)
        compose.onNode(what).performClick()
    }

    private fun wait(what: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(what, WAIT)

    @Test
    fun aGameIsReviewedMomentByMoment() = start("/games") {
        wait(hasTestTag("game-row"))
        compose.onAllNodesWithTag("game-row").onFirst().performClick()
        tap(hasText("Start Review · 3 Moments"))
        repeat(3) { moment ->
            wait(hasText("Moment ${moment + 1} of 3", substring = true, ignoreCase = true))
            tap(hasText("Reveal the Answer"))
            wait(hasText("Best was", substring = true))
            tap(hasText(if (moment < 2) "Next Moment" else "Finish Review"))
        }
        // The walk is gone from the back stack: back leads to the list.
        wait(hasText("Your Games") or hasText("Review complete") or hasContentDescription("Review complete"))
        Espresso.pressBack()
        wait(hasTestTag("game-row"))
    }

    @Test
    fun theCoachAnswersAQuestion() = start("/review/cmuiis3aktoq8d299j90i4r67/coach?ply=36") {
        wait(hasTestTag("coach-question"))
        compose.onNodeWithTag("coach-question").performTextInput("Why not take the bishop?")
        tap(hasTestTag("coach-send"))
        wait(hasContentDescription("You asked: Why not take the bishop?"))
        // The button stops the answer while it comes; then it sends again.
        wait(hasTestTag("coach-send"))
        wait(hasTestTag("report-answer"))
        compose.onNode(isHeading() and hasText("Ask the coach")).assertIsDisplayed()
    }

    private companion object {
        const val WAIT = 20_000L
    }
}
