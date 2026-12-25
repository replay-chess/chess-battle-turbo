package tech.playchess.replaychess

import android.graphics.Bitmap
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.SemanticsMatcher
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Home and training with the recorded answers, from the hub to the summary and back. With the instrumentation argument
 * `shots=<name>` every stop is also written as a picture to the app's own folder on the phone, `shots/<name>`.
 */
@RunWith(AndroidJUnit4::class)
class TrainFlowTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val folder = InstrumentationRegistry.getArguments().getString("shots")?.let {
        File(InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir("shots"), it)
    }

    private fun start(route: String, test: () -> Unit) = ActivityScenario.launch<MainActivity>(fixtureStart(route)).use { test() }

    private fun see(what: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil("${what.description} is on the screen", 20_000) { compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty() }
        return compose.onAllNodes(what).onFirst()
    }

    private fun see(tag: String) = see(hasTestTag(tag))

    private fun shoot(name: String) {
        if (folder == null) return
        // Fades and pictures come to rest.
        compose.waitForIdle()
        Thread.sleep(700)
        folder.mkdirs()
        val picture = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        File(folder, "$name.png").outputStream().use { check(picture.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    @Test
    fun fromThePlanToTheSummary() = start("/train") {
        see("hub-plan").assertIsDisplayed()
        shoot("hub")
        see("hub-start").performClick()
        see("trainer-hint")
        shoot("runner-1-start")
        see("trainer-hint").performClick()
        see("trainer-note")
        shoot("runner-2-hint")
        see("trainer-hint").performClick()
        shoot("runner-3-arrow")
        see("trainer-more").performClick()
        see(hasText("Show Solution"))
        shoot("runner-4-menu")
        see(hasText("Show Solution")).performClick()
        val again = see("grade-again")
        shoot("runner-5-shown")
        again.performScrollTo().performClick()
        see("trainer-hint")
        shoot("runner-6-next")
        see("trainer-more").performClick()
        see(hasText("End Session")).performClick()
        see("summary-title")
        shoot("summary")
        compose.onNodeWithTag("summary").performTouchInput { swipeUp() }
        shoot("summary-2")
        see("summary-back").performClick()
        see("hub-plan").assertIsDisplayed()
    }

    @Test
    fun theBankFiltersAndRemoves() = start("/train/bank") {
        see("bank-row")
        shoot("bank")
        see("bank-filter").performClick()
        see("filter-hangingPiece").performScrollTo().performClick()
        shoot("bank-filter")
        see("filter-show").performClick()
        see("bank-row")
        shoot("bank-filtered")
        see(hasContentDescription("More for", substring = true)).performClick()
        see(hasText("Remove From Bank"))
        shoot("bank-menu")
        // The clock of the test runs on until nothing moves: a free clock would close the toast at once.
        compose.mainClock.autoAdvance = false
        see(hasText("Remove From Bank")).performClick()
        compose.mainClock.advanceTimeBy(1_500)
        compose.onNodeWithText("Undo").assertIsDisplayed()
        shoot("bank-removed")
        compose.onNodeWithText("Undo").performClick()
        compose.mainClock.advanceTimeBy(1_500)
        compose.mainClock.autoAdvance = true
        see("bank-row").performClick()
        // On a wide screen a tap shows the position beside the list first.
        val solve = hasText("Solve This One")
        see(hasTestTag("trainer-status") or solve)
        if (compose.onAllNodes(solve).fetchSemanticsNodes().isNotEmpty()) see(solve).performClick()
        see("trainer-status")
        shoot("bank-solve")
    }

    @Test
    fun aThemeStartsPuzzles() = start("/train") {
        see("hub-puzzles").performScrollTo()
        shoot("hub-2")
        see("hub-puzzles").performClick()
        val theme = see("theme-fork")
        shoot("themes")
        theme.performClick()
        see("trainer-board")
        shoot("puzzle")
        // The move of the other side has been shown, and the board is the person's.
        compose.waitUntil(20_000) { compose.onAllNodes(hasText("to move", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        shoot("puzzle-2")
    }

    @Test
    fun aWeaknessStartsADrill() = start("/train/weakness") {
        see("weakness-headline").assertIsDisplayed()
        shoot("weakness")
        see("weakness-drill").performScrollTo().performClick()
        see("drill-start")
        shoot("drill")
        see("drill-start").performClick()
        see("trainer-status")
        Espresso.pressBack()
        see("weakness-headline")
        for (tab in listOf("Clock", "Openings", "Strengths")) {
            see(hasText(tab)).performScrollTo().performClick()
            compose.onNodeWithTag("weakness").performTouchInput { swipeUp() }
            shoot("weakness-${tab.lowercase()}")
        }
    }

    @Test
    fun theStreakAndItsMilestones() = start("/train") {
        see("hub-streak").performClick()
        see("streak-sheet")
        see(hasText("Next", ignoreCase = true))
        shoot("streak")
        see(hasText("See All Milestones")).performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("streak-sheet")).fetchSemanticsNodes().isEmpty() }
    }

    @Test
    fun homeFromTopToBottom() = start("/home") {
        see(hasText("Good evening", substring = true)).assertIsDisplayed()
        shoot("home")
        see(hasText("See Profile")).performScrollTo()
        shoot("home-2")
        see(hasText("All Games")).performScrollTo()
        shoot("home-3")
        see(hasText("Review 10", substring = true)).performScrollTo().performClick()
        see("trainer-status")
    }
}
