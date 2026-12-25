package tech.playchess.replaychess

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.designsystem.component.RcToastHost
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.OverlayState
import tech.playchess.replaychess.shell.Overlays
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The toast, the dialog and the sheet that a screen asks for. */
@RunWith(AndroidJUnit4::class)
class OverlayTest {
    @get:Rule
    val compose = createComposeRule()

    private val overlays = OverlayState()

    private fun show(dark: Boolean) = compose.setContent {
        RcTheme(dark = dark) {
            Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
                RcToastHost(overlays.toasts, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(16.dp))
            }
            Overlays(overlays)
        }
    }

    @Test
    fun toastWithUndo() {
        var undone = 0
        show(dark = false)
        // The test clock runs on until nothing moves: a free clock would close the toast at once.
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { overlays.toast(RcToast("Mistake removed from the bank.", RcToastKind.Undo, actionLabel = "Undo", onAction = { undone++ })) }
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("Mistake removed from the bank.").assertIsDisplayed()
        compose.picture("toast-undo-light")
        compose.onNodeWithText("Undo").performClick()
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("Mistake removed from the bank.").assertDoesNotExist()
        assertEquals(1, undone)
    }

    @Test
    fun toastGoesAwayByItself() {
        show(dark = true)
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { overlays.toast(RcToast("You are offline. Cached pages still work.", RcToastKind.Warning)) }
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("You are offline. Cached pages still work.").assertIsDisplayed()
        compose.picture("toast-warning-dark")
        val toast = compose.onAllNodesWithText("You are offline. Cached pages still work.")
        var millis = 1_000L
        while (toast.fetchSemanticsNodes().isNotEmpty() && millis < 60_000) {
            compose.mainClock.advanceTimeBy(100)
            millis += 100
        }
        // Not to the second: the toast looks at the clock of the phone, and this test moves the one of Compose.
        assertTrue(millis >= RcToastKind.Warning.millis && toast.fetchSemanticsNodes().isEmpty(), "It stayed for $millis ms")
    }

    @Test
    fun dialogRunsTheChosenAction() {
        var resigned = 0
        show(dark = false)
        compose.runOnIdle {
            overlays.dialog(
                RcDialog(
                    title = "Resign this game?",
                    text = "The game counts as a loss.",
                    confirmLabel = "Resign",
                    dismissLabel = "Keep Playing",
                    destructive = true,
                    onConfirm = { resigned++ },
                ),
            )
        }
        compose.onNodeWithText("Keep Playing").assertIsDisplayed()
        compose.picture("dialog-light")
        compose.onNodeWithText("Resign").performClick()
        compose.onNodeWithText("Resign this game?").assertDoesNotExist()
        assertEquals(1, resigned)
    }

    @Test
    fun sheetClosesWithItsButton() {
        show(dark = true)
        compose.runOnIdle {
            overlays.sheet("Filter Games") { Text("Rapid", Modifier.padding(16.dp), RcTheme.colors.text, style = RcTheme.type.body) }
        }
        compose.onNodeWithText("Rapid").assertIsDisplayed()
        compose.picture("sheet-dark")
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntil(10_000) { overlays.sheet == null }
        compose.onNodeWithText("Rapid").assertDoesNotExist()
    }
}
