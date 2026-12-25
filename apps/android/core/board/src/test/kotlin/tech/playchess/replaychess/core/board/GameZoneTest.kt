package tech.playchess.replaychess.core.board

import android.os.SystemClock
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.board.game.RcStudyZone
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
class GameZoneTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `the button stays where it is when TalkBack counts the seconds`() {
        val until = SystemClock.elapsedRealtime() + 20_000
        compose.setContent { RcTheme(dark = false) { RcStudyZone(until, "Moves are locked while you plan.", onReady = {}) } }
        val before = compose.onNodeWithText("I’m Ready").getUnclippedBoundsInRoot()
        compose.mainClock.advanceTimeBy(6_000)
        compose.onNodeWithContentDescription("15 seconds left").assertExists()
        assertEquals(before, compose.onNodeWithText("I’m Ready").getUnclippedBoundsInRoot())
    }
}
