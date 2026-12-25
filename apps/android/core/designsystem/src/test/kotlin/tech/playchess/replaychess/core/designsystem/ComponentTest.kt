package tech.playchess.replaychess.core.designsystem

import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertRangeInfoEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcMenuCard
import tech.playchess.replaychess.core.designsystem.component.RcMenuItem
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcStepper
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.RcToastHost
import tech.playchess.replaychess.core.designsystem.haptic.LocalRcHaptics
import tech.playchess.replaychess.core.designsystem.haptic.RcHaptics
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastCenter
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(RobolectricTestRunner::class)
class ComponentTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(content: @Composable () -> Unit) = compose.setContent { RcTheme(dark = false, content = content) }

    @Test
    fun `a button that loads keeps its size and takes no taps`() {
        var taps = 0
        var loading by mutableStateOf(false)
        show { RcButton("Leave", { taps++ }, Modifier.testTag("button"), loading = loading) }
        val button = compose.onNodeWithTag("button")
        button.performClick()
        val before = button.getUnclippedBoundsInRoot()
        loading = true
        button.performClick()
        assertEquals(1, taps)
        assertEquals(before, button.getUnclippedBoundsInRoot())
        button.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Loading"))
    }

    @Test
    fun `a disabled button takes no taps`() {
        var taps = 0
        show { RcButton("Accept", { taps++ }, size = RcButtonSize.Large, enabled = false) }
        compose.onNodeWithText("Accept").assertIsNotEnabled().assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(0, taps)
    }

    @Test
    fun `capitals are for the eye only`() {
        show { RcTag("Best move") }
        compose.onNodeWithText("Best move").assertExists()
    }

    @Test
    fun `segments choose once and say what is chosen`() {
        var chosen by mutableStateOf("Blitz")
        val changes = mutableListOf<String>()
        var haptics = 0
        compose.setContent {
            RcTheme(dark = false) {
                androidx.compose.runtime.CompositionLocalProvider(LocalRcHaptics provides RcHaptics { haptics++ }) {
                    RcSegmented(listOf("Bullet", "Blitz").map { RcOption(it, it) }, chosen, { chosen = it; changes += it }, "Speed")
                }
            }
        }
        compose.onNodeWithText("Blitz").assertIsSelected().performClick()
        compose.onNodeWithText("Bullet").performClick()
        compose.onNodeWithText("Bullet").assertIsSelected()
        assertEquals(listOf("Bullet"), changes)
        assertEquals(1, haptics)
    }

    @Test
    fun `a stepper moves by its step, with buttons and with TalkBack`() {
        var value by mutableIntStateOf(10)
        show { RcStepper(value, { value = it }, 5..30, "Puzzles a day", step = 5) }
        compose.onNodeWithContentDescription("More").performClick()
        assertEquals(15, value)
        val stepper = compose.onNodeWithContentDescription("Puzzles a day")
        stepper.assertRangeInfoEquals(ProgressBarRangeInfo(15f, 5f..30f, 4))
        stepper.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(21.2f)) }
        assertEquals(20, value)
        repeat(3) { compose.onNodeWithContentDescription("More").performClick() }
        assertEquals(30, value)
        compose.onNodeWithContentDescription("More").assertIsNotEnabled()
    }

    @Test
    fun `a text field has a name, tells its error and sends`() {
        val state = TextFieldState()
        var sent = ""
        show { RcTextField(state, "Username", error = "This name is taken", onSubmit = { sent = state.text.toString() }) }
        val field = compose.onNodeWithContentDescription("Username")
        field.assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, "This name is taken"))
        field.performTextInput("morphy")
        field.performImeAction()
        assertEquals("morphy", sent)
    }

    @Test
    fun `the value of a row stands at its end and a long one leaves room for the title`() {
        var value by mutableStateOf("On")
        show { RcSettingsRow("Notifications", {}, Modifier.width(320.dp), value = value, chevron = false) }
        fun edge(text: String) = compose.onNodeWithText(text, useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertEquals(304f, edge("On").right.value, 1f)
        value = "A value that is far longer than the room in this row"
        val bounds = edge(value)
        assertEquals(304f, bounds.right.value, 1f)
        assert(bounds.left > 100.dp)
    }

    @Test
    fun `a menu closes before it acts, and what is off does nothing`() {
        val log = mutableListOf<String>()
        show {
            RcMenuCard(
                listOf(RcMenuItem("Flip board") { log += "flip" }, RcMenuItem("Take back", enabled = false) { log += "back" }),
                onDismiss = { log += "closed" },
            )
        }
        compose.onNodeWithText("Flip board").performClick()
        compose.onNodeWithText("Take back").assertIsNotEnabled().performClick()
        assertEquals(listOf("closed", "flip"), log)
    }

    @Test
    fun `a toast leaves by itself, its button runs once, and the next one follows`() {
        var undone = 0
        compose.mainClock.autoAdvance = false
        val toasts = RcToastCenter { compose.mainClock.currentTime }
        show { RcToastHost(toasts) }
        compose.runOnIdle {
            toasts.show(RcToast("Mistake removed.", RcToastKind.Undo, "Undo") { undone++ })
            toasts.show(RcToast("Link copied."))
        }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithText("Undo").performClick()
        compose.mainClock.advanceTimeBy(500)
        assertEquals(1, undone)
        compose.onNodeWithText("Mistake removed.").assertDoesNotExist()
        compose.onNodeWithText("Link copied.").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(3_500)
        compose.onNodeWithText("Link copied.").assertDoesNotExist()
        assertEquals(null, toasts.current)
    }

    @Test
    fun `two buttons stand side by side, and below each other when a label does not fit`() {
        var width by mutableStateOf(320.dp)
        show {
            RcButtonPair(
                Modifier.width(width),
                first = { RcButton("Reject Non-Essential", {}, it) },
                second = { RcButton("Accept All", {}, it) },
            )
        }
        val first = compose.onNodeWithText("Reject Non-Essential")
        val second = compose.onNodeWithText("Accept All")
        assertEquals(first.getUnclippedBoundsInRoot().top, second.getUnclippedBoundsInRoot().top)
        assertEquals(first.getUnclippedBoundsInRoot().width, second.getUnclippedBoundsInRoot().width)
        width = 100.dp
        assertEquals(8.dp, second.getUnclippedBoundsInRoot().top - first.getUnclippedBoundsInRoot().bottom)
        assertEquals(100.dp, second.getUnclippedBoundsInRoot().width)
    }
}
