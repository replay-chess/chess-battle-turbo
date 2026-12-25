package tech.playchess.replaychess.feature.game

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.model.BoardCoords
import tech.playchess.replaychess.core.data.model.BoardPreferences
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.PremoveMode
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.game.ui.BoardSheet
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
class BoardSheetTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(board: BoardPreferences): FakePrefs {
        val prefs = FakePrefs(Preferences(board = board))
        compose.setContent {
            RcTheme { Box(Modifier.verticalScroll(rememberScrollState())) { BoardSheet(prefs, isClockRunning = false) } }
        }
        return prefs
    }

    private fun tap(text: String) {
        compose.onNodeWithText(text).performScrollTo().performClick()
        compose.waitForIdle()
    }

    @Test
    fun `off and on again keeps what was chosen in Settings`() {
        val prefs = show(BoardPreferences(coords = BoardCoords.Outside, premove = PremoveMode.Three))
        tap("Coordinates")
        tap("Premoves")
        assertEquals(BoardCoords.Off to PremoveMode.Off, prefs.preferences.value.board.let { it.coords to it.premove })
        tap("Coordinates")
        tap("Premoves")
        assertEquals(BoardCoords.Outside to PremoveMode.Three, prefs.preferences.value.board.let { it.coords to it.premove })
    }

    @Test
    fun `a switch that was off turns on the usual value`() {
        val prefs = show(BoardPreferences(coords = BoardCoords.Off, premove = PremoveMode.Off))
        tap("Coordinates")
        tap("Premoves")
        assertEquals(BoardCoords.Inside to PremoveMode.One, prefs.preferences.value.board.let { it.coords to it.premove })
    }
}
