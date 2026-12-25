package tech.playchess.replaychess

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.board.BoardTags

/** The game screen in fixture mode: a game against the engine, and one against a person that the socket script plays. */
@RunWith(AndroidJUnit4::class)
class GameTest {
    @get:Rule val compose = createEmptyComposeRule()

    private fun play(route: String, scenario: () -> Unit) = ActivityScenario.launch<MainActivity>(fixtureStart(route)).use { scenario() }

    private fun see(matcher: SemanticsMatcher, millis: Long = 20_000): SemanticsNodeInteraction {
        compose.waitUntil("$matcher", millis) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
        return compose.onAllNodes(matcher)[0]
    }

    private fun see(text: String, millis: Long = 20_000) = see(hasText(text, substring = true) or hasContentDescription(text, substring = true), millis)

    private fun tap(label: String) = see((hasText(label) or hasContentDescription(label)) and hasClickAction()).performClick()

    /** Taps the two squares of a move, on the board as [isWhite] sees it. */
    private fun move(uci: String, isWhite: Boolean) {
        for (name in listOf(uci.take(2), uci.drop(2))) {
            compose.onNodeWithTag(BoardTags.BOARD).performTouchInput {
                val file = name[0] - 'a'
                val rank = '8' - name[1]
                click(Offset(((if (isWhite) file else 7 - file) + 0.5f) * width / 8, ((if (isWhite) rank else 7 - rank) + 0.5f) * height / 8))
            }
        }
    }

    @Test
    fun aGameAgainstTheEngine() = play("/game/cmf8klfshmvb3n26ffkbl678w") {
        see("Clocks start once both sides")
        move("e2e4", isWhite = true)
        // The engine is the real one: any reply will do.
        see(hasContentDescription("1. White, e4"))
        see(hasContentDescription("Take back your last move") and hasClickAction() and isOn(), 30_000).performClick()
        see("Took back")

        tap("Hint")
        see(hasTestTag("game-hint"), 30_000).assertIsDisplayed()

        move("d2d4", isWhite = true)
        see(hasContentDescription("1. White, d4"))
        see(hasContentDescription("Take back your last move") and isOn(), 30_000)
        see(hasContentDescription("More: ", substring = true)).performClick()
        tap("Resign…")
        see("Resign this game?")
        tap("Resign")
        see(hasTestTag("game-over"))
        see("You resigned")
        see(hasTestTag("game-browse")).performClick()
        see(hasContentDescription("Previous move")).assertIsDisplayed()
    }

    @Test
    fun aGameAgainstAPersonToMate() = play("/game/cmbqbm4fgt127rw3kg0p28ov1") {
        see("Opponent disconnected")
        // The script brings him back after nine seconds; a busy emulator needs longer to show it.
        see("martin_k reconnected.", 60_000)
        for (uci in "f6f3 b3a1 a1c2 c8h3 c2d4 d4e2".split(" ")) {
            compose.waitUntil(uci, 20_000) {
                compose.onAllNodes(hasContentDescription("Your move", substring = true)).fetchSemanticsNodes().isNotEmpty()
            }
            move(uci, isWhite = false)
            compose.waitForIdle()
        }
        see(hasTestTag("game-over"), 30_000)
        see("You won by checkmate")
        see(hasText("Rematch") and hasClickAction()).assertIsDisplayed()
    }

    /** R25: a live game is not left by accident. */
    @Test
    fun leavingALiveGameAsksFirst() = play("/game/cmtbait8rmurmdru1jnnrkb5e") {
        see("vera_b")
        see(hasTestTag(BoardTags.BOARD))
        see(isRoot())
        Espresso.pressBack()
        see("Leave this game?")
        see("30 seconds")
        tap("Keep Playing")
        compose.onNodeWithTag(BoardTags.BOARD).assertIsDisplayed()

        see(hasContentDescription("More: ", substring = true)).performClick()
        see(hasText("Report This Game")).performScrollTo().assertIsDisplayed()
    }

    private fun isOn() = SemanticsMatcher("is enabled") {
        androidx.compose.ui.semantics.SemanticsProperties.Disabled !in it.config
    }
}
