package tech.playchess.replaychess.core.board.game

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing

/** True while a screen reader runs. The board screens then show [RcMoveField]. */
@Composable
fun rememberScreenReader(): Boolean {
    val context = LocalContext.current
    val manager = remember(context) { context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager }
    var runs by remember(manager) { mutableStateOf(manager.hasScreenReader()) }
    DisposableEffect(manager) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { runs = manager.hasScreenReader() }
        manager?.addTouchExplorationStateChangeListener(listener)
        onDispose { manager?.removeTouchExplorationStateChangeListener(listener) }
    }
    return runs
}

private fun AccessibilityManager?.hasScreenReader(): Boolean = this != null && isTouchExplorationEnabled &&
    getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_SPOKEN).isNotEmpty()

/** Typing a move, for people who use a screen reader or a switch. Show it under the board while [rememberScreenReader]. */
@Composable
fun RcMoveField(fen: String, onMove: (UciMove) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val state = rememberTextFieldState()
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(state) { snapshotFlow { state.text.toString() }.collect { if (it.isNotEmpty()) problem = null } }
    val play = {
        val text = state.text.toString()
        val move = moveOf(text, fen)
        if (move != null) {
            state.clearText()
            onMove(move)
        } else if (text.isNotBlank()) {
            problem = "That is not a legal move here."
        }
    }
    RcField("Type a move", modifier, hint = "For example Nf3, exd5 or O-O.", error = problem) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcTextField(
                state = state,
                label = "Type a move",
                modifier = Modifier.weight(1f).testTag("move-field"),
                placeholder = "Nf3",
                error = problem,
                enabled = enabled,
                imeAction = ImeAction.Send,
                onSubmit = play,
            )
            RcButton("Play", play, size = RcButtonSize.Large, enabled = enabled)
        }
    }
}

/** Reads "Nf3", "nf3", "e2e4", "e2-e4", "0-0" and "e8=Q" in the position [fen]. Null when it is not a legal move. */
internal fun moveOf(text: String, fen: String): UciMove? {
    val chess = runCatching { Chess(fen) }.getOrNull() ?: return null
    val typed = text.trim()
    val squares = typed.lowercase().replace("-", "").replace("=", "")
    val move = (if (UciMove.parse(squares) != null) chess.play(squares) else null)
        ?: chess.playSan(typed)
        ?: chess.playSan(typed.replaceFirstChar(Char::uppercaseChar))
        ?: return null
    return UciMove(move.from, move.to, move.promotion)
}
