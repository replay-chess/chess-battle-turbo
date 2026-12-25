package tech.playchess.replaychess.core.board.input

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens

/** One finger: taps, drags of a piece and drawn arrows. A finger the board has no use for is left to the page. */
internal suspend fun PointerInputScope.boardGestures(controller: BoardController) = awaitEachGesture {
    val slop = RcBoardTokens.dragSlop.dp.toPx()
    val down = awaitFirstDown()
    val isMouse = down.type == PointerType.Mouse
    val grip = controller.touchDown(down.position, isMouse && currentEvent.buttons.isSecondaryPressed, isMouse)
    var isOver = false
    try {
        when (grip) {
            BoardController.Grip.None -> {
                // Still a tap when the finger leaves again without a scroll.
                val up = awaitStillUp(down, slop)
                if (up != null) controller.touchUp(up.position) else controller.touchCancelled()
                isOver = true
                return@awaitEachGesture
            }
            BoardController.Grip.MayDraw -> {
                val pressMillis = RcBoardTokens.arrowPressMs.toLong()
                var up: PointerInputChange? = null
                val ended = withTimeoutOrNull(pressMillis) {
                    up = awaitStillUp(down, slop)
                    true
                }
                if (ended != null) {
                    up?.let { controller.touchUp(it.position) } ?: controller.touchCancelled()
                    isOver = true
                    return@awaitEachGesture
                }
                controller.startDrawing()
            }
            BoardController.Grip.Held -> down.consume()
        }
        follow(down.id) { change ->
            if (change.changedToUpIgnoreConsumed()) {
                if (change.isConsumed) controller.touchCancelled() else controller.touchUp(change.position)
                isOver = true
            } else {
                controller.touchMoved(change.position, slop)
            }
            change.consume()
        }
    } finally {
        // The system took the finger away, or the board left the screen.
        if (!isOver) controller.touchCancelled()
    }
}

/** The finger leaving near where it landed. Null: it moved, or somebody else took it. */
private suspend fun AwaitPointerEventScope.awaitStillUp(down: PointerInputChange, slop: Float): PointerInputChange? {
    while (true) {
        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: return null
        if (change.isConsumed || (change.position - down.position).getDistance() > slop) return null
        if (change.changedToUpIgnoreConsumed()) return change
    }
}

/** Every event of one finger until it is up. */
private suspend fun AwaitPointerEventScope.follow(id: PointerId, onChange: (PointerInputChange) -> Unit) {
    while (true) {
        val change = awaitPointerEvent().changes.firstOrNull { it.id == id } ?: return
        onChange(change)
        if (!change.pressed) return
    }
}
