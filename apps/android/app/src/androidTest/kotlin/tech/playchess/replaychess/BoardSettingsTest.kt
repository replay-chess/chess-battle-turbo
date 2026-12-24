package tech.playchess.replaychess

import android.content.Context
import android.graphics.Bitmap
import android.view.View
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.BoardCoords
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.launch.DebugParts
import tech.playchess.replaychess.shell.ShellViewModel
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/** A board on a screen of the real shell follows the settings at once: its colours, and whether it vibrates. */
@RunWith(AndroidJUnit4::class)
class BoardSettingsTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()

    /** Stands in for the window, which would only pass it on to the motor. */
    private class CountingView(context: Context) : View(context) {
        var haptics = 0

        override fun performHapticFeedback(feedbackConstant: Int): Boolean {
            haptics++
            return true
        }
    }

    @Test
    fun theBoardFollowsTheSettings() = ActivityScenario.launch<MainActivity>(fixtureStart()).use { scenario ->
        val parts = DebugParts.of(context)
        val prefs = parts.services().prefs
        val before = prefs.preferences.value
        val window = CountingView(context)
        scenario.onActivity { activity ->
            val shell = ViewModelProvider(activity)[ShellViewModel::class.java]
            shell.screens.replace(AppRoute.Search::class) { RcBoard(whiteToMove, Modifier.fillMaxWidth().testTag(BOARD)) }
            parts.haptics().attach(window)
            shell.navigator.push(AppRoute.Search())
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag(BOARD)).fetchSemanticsNodes().isNotEmpty() }

        prefs.update { it.copy(board = it.board.copy(theme = BoardTheme.Graphite, coords = BoardCoords.Off), sound = it.sound.copy(haptics = true)) }
        val graphite = squares()
        prefs.update { it.copy(board = it.board.copy(theme = BoardTheme.entries.first { theme -> theme != BoardTheme.Graphite })) }
        assertNotEquals(graphite, squares(), "The squares kept their colours")

        tap(column = 4)
        assertEquals(1, window.haptics, "A picked piece is felt")
        prefs.update { it.copy(sound = it.sound.copy(haptics = false)) }
        tap(column = 3)
        assertEquals(1, window.haptics, "Haptics are off, and the board still vibrates")
        prefs.update { it.copy(sound = it.sound.copy(haptics = true)) }
        tap(column = 2)
        assertEquals(2, window.haptics)
        prefs.update { before }
    }

    /** The colours of e4 and d4, both empty at the start. */
    private fun squares(): List<Int> {
        compose.waitForIdle()
        val picture = compose.onNodeWithTag(BOARD).captureToImage().asAndroidBitmap().copy(Bitmap.Config.ARGB_8888, false)
        val square = picture.width / 8
        return listOf(4, 3).map { column -> picture.getPixel(square * column + square / 2, square * 4 + square / 2) }
    }

    /** A pawn of the second rank. */
    private fun tap(column: Int) {
        compose.onNodeWithTag(BOARD).performTouchInput {
            down(Offset(width / 8f * (column + 0.5f), height / 8f * 6.5f))
            up()
        }
        compose.waitForIdle()
    }

    private companion object {
        const val BOARD = "board-under-test"
        const val START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        val whiteToMove = BoardModel(START, input = BoardInput.Move(Side.WHITE, BoardModel.premoveTargets(START, Side.WHITE)))
    }
}
