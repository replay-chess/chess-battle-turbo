package tech.playchess.replaychess

import android.content.ContentValues
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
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
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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

/** The toast, the dialog and the sheet that a screen asks for. Pictures go to Pictures/replaychess-test on the phone. */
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
        picture("toast-undo-light")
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
        picture("toast-warning-dark")
        compose.mainClock.advanceTimeBy(RcToastKind.Warning.millis + 1_000)
        compose.onNodeWithText("You are offline. Cached pages still work.").assertDoesNotExist()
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
        picture("dialog-light")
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
        picture("sheet-dark")
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntil(10_000) { overlays.sheet == null }
        compose.onNodeWithText("Rapid").assertDoesNotExist()
    }

    private fun picture(name: String) {
        compose.waitForIdle()
        // The test clock is ahead of the screen: the window needs real time to draw and to fade in.
        SystemClock.sleep(1_500)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "$name.png")
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/replaychess-test")
        }
        val resolver = instrumentation.targetContext.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return
        resolver.openOutputStream(uri)?.use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }
}
