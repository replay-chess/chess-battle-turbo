package tech.playchess.replaychess

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.test.fail

/** From the Play hub into a game on every way there is, and through a tournament. */
@RunWith(AndroidJUnit4::class)
class PlayTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    /** The clock of the test goes on with the real one: the scripts of the socket play in real time. */
    private fun start(route: String, test: () -> Unit) {
        ActivityScenario.launch<MainActivity>(fixtureStart(route)).use {
            compose.mainClock.autoAdvance = false
            test()
        }
    }

    private fun wait(what: String, seconds: Int = 15, isTrue: () -> Boolean) {
        repeat(seconds * 20) {
            if (isTrue()) return
            Thread.sleep(50)
            compose.mainClock.advanceTimeBy(50)
        }
        fail("Waited $seconds s for: $what")
    }

    private fun shows(tag: String, seconds: Int = 15): SemanticsNodeInteraction {
        val nodes = compose.onAllNodesWithTag(tag)
        wait("$tag on the screen", seconds) { nodes.fetchSemanticsNodes().isNotEmpty() }
        return nodes.onFirst()
    }

    private fun gone(tag: String, seconds: Int = 15) =
        wait("$tag to go", seconds) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty() }

    private fun button(text: String): SemanticsNodeInteraction {
        val nodes = compose.onAllNodes(hasText(text) and hasClickAction())
        wait("the button $text") { nodes.fetchSemanticsNodes().isNotEmpty() }
        return nodes.onFirst()
    }

    /** A tap, and the time the screen needs to answer it. */
    private fun SemanticsNodeInteraction.tap() {
        performClick()
        compose.mainClock.advanceTimeBy(500)
    }

    private fun SemanticsNodeInteraction.scrollAndTap() {
        compose.mainClock.autoAdvance = true
        performScrollTo()
        compose.mainClock.autoAdvance = false
        tap()
    }

    /** The game covers the tabs and every screen of this feature. */
    private fun assertGameIsOpenAfter(tag: String) {
        gone(tag)
        val tabs = compose.onAllNodes(hasText("Learn") and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected))
        wait("the tab bar to go") { tabs.fetchSemanticsNodes().isEmpty() }
        wait("the hub to go") { compose.onAllNodesWithTag("hub-play").fetchSemanticsNodes().isEmpty() }
    }

    @Test
    fun aBotGameStartsFromTheHub() = start("/play?tab=bot") {
        shows("hub-strength")
        shows("hub-play").tap()
        assertGameIsOpenAfter("hub-play")
    }

    @Test
    fun aMatchIsFoundAndTheGameOpens() = start("/play?tab=online&tc=5%2B3&pos=legend") {
        shows("hub-play").tap()
        shows("queue-searching")
        shows("queue-matched", seconds = 20).assertIsDisplayed()
        assertGameIsOpenAfter("queue-matched")
    }

    @Test
    fun backLeavesTheQueue() = start("/play?tab=online&tc=5%2B3&pos=legend") {
        shows("hub-play").tap()
        shows("queue-searching")
        Espresso.pressBackUnconditionally()
        shows("hub-play").assertIsDisplayed()
    }

    @Test
    fun aFriendChallengeIsMadeAndCancelled() = start("/play?tab=friend") {
        shows("hub-play").tap()
        shows("challenge-waiting")
        shows("copy-link")
        button("Cancel Challenge").scrollAndTap()
        gone("challenge-waiting")
    }

    @Test
    fun anInvitationIsAccepted() = start("/join/DH43FVR9") {
        shows("challenge-accept").tap()
        assertGameIsOpenAfter("challenge-accept")
    }

    @Test
    fun aDeadLinkSaysSo() = start("/join/ZZZZZZZZ") { shows("challenge-unavailable").assertIsDisplayed() }

    @Test
    fun theTournamentListOpensAnArenaAndTakesAnInviteCode() = start("/play") {
        button("Tournaments").tap()
        shows("arena-card")
        button("Upcoming").tap()
        shows("arena-endgame-evening").tap()
        shows("arena-open").tap()
        shows("join-button")
        Espresso.pressBackUnconditionally()
        gone("join-button")

        shows("tournaments-invite").tap()
        shows("invite-field")
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput("jb9n6c1v")
        shows("invite-open").tap()
        shows("join-button").tap()
        button("Open Lobby").tap()
        shows("lobby-seed")
    }

    @Test
    fun anArenaPairsAndOpensTheGame() = start("/t/christmas-eve-arena") {
        shows("pairing-idle")
        // The story sends the result of another game before it listens to Find Match.
        val pause = System.currentTimeMillis() + 5_000
        wait("the first result") { System.currentTimeMillis() > pause }
        shows("find-match").tap()
        shows("pairing-searching")
        shows("pairing-matched", seconds = 20)
        wait("the opponent") { compose.onAllNodesWithText("e4_enjoyer", substring = true).fetchSemanticsNodes().isNotEmpty() }
        gone("pairing-matched")
    }

    @Test
    fun theResultsLeadToMyGames() = start("/t/midwinter-opera-arena/results") {
        shows("results-review").scrollAndTap()
        gone("results")
    }
}
