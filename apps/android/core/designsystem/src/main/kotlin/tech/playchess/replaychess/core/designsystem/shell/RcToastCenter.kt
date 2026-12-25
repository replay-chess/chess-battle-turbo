package tech.playchess.replaychess.core.designsystem.shell

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The one place where toasts go. One is on the screen; the others wait and are shown one after the other. While others wait,
 * one that stays long (a challenge: 60 s) gives way after its turn and comes back for the rest of its time.
 *
 * It holds no timer: `RcToastHost` draws the current one and calls [turnIsOver] when its time has come. Main thread only.
 */
@Stable
class RcToastCenter(private val now: () -> Long = SystemClock::elapsedRealtime) {
    /** A toast on the screen. A new one for every turn. */
    internal class Turn(
        val toast: RcToast,
        /** What was left of its time at the beginning of this turn. */
        val left: Long,
        /** A screen reader said it in an earlier turn. */
        val isTold: Boolean,
        val startedAt: Long,
    )

    private class Waiting(val toast: RcToast, val left: Long, val isTold: Boolean = false)

    internal var turn: Turn? by mutableStateOf(null)
        private set
    private val queue = mutableStateListOf<Waiting>()

    /** The one on the screen. */
    val current: RcToast? get() = turn?.toast

    /** Those that come after it. */
    val waiting: List<RcToast> get() = queue.map { it.toast }

    /** The places that can show toasts. The last one is in front: a sheet is a window over the one of the app. */
    private val hosts = mutableStateListOf<Any>()

    internal fun isInFront(host: Any): Boolean = hosts.lastOrNull() === host

    internal fun enter(host: Any) {
        hosts += host
    }

    internal fun leave(host: Any) {
        hosts -= host
    }

    /** How long somebody needs for a toast. The host knows the accessibility settings of the phone. */
    internal var timeFor: (RcToast) -> Long = RcToast::millis

    fun show(toast: RcToast) {
        val next = Waiting(toast, timeFor(toast))
        val same = queue.indexOfFirst { it.toast.id == toast.id }
        when {
            current == null || current?.id == toast.id -> present(next)
            same >= 0 -> queue[same] = next
            else -> queue += next
        }
    }

    /** Takes this one away, wherever it is. One with the same id that came later stays. */
    fun close(toast: RcToast) {
        if (current === toast) next() else queue.removeAll { it.toast === toast }
    }

    /** The thing that the message was about is over. */
    fun close(id: String) {
        queue.removeAll { it.toast.id == id }
        if (current?.id == id) next()
    }

    /** Nothing more: somebody else is here now. */
    fun closeAll() {
        queue.clear()
        turn = null
    }

    /** Milliseconds until [turnIsOver] is due. It becomes less when another toast comes. */
    internal fun untilTurnIsOver(): Long {
        val shown = turn ?: return 0
        val length = if (queue.isEmpty()) shown.left else minOf(shown.left, TURN_MILLIS)
        return (length - elapsed(shown)).coerceAtLeast(0)
    }

    internal fun turnIsOver() {
        turn?.let { shown ->
            val left = shown.left - elapsed(shown)
            if (left >= LEAST_REST_MILLIS) queue += Waiting(shown.toast, left, isTold = true)
        }
        next()
    }

    private fun next() {
        if (queue.isEmpty()) turn = null else present(queue.removeAt(0))
    }

    private fun present(next: Waiting) {
        turn = Turn(next.toast, next.left, next.isTold, now())
    }

    private fun elapsed(shown: Turn) = now() - shown.startedAt

    private companion object {
        /** How long a toast is safe from the ones that wait. */
        const val TURN_MILLIS = 6_000L

        /** Less than this is not worth coming back for. */
        const val LEAST_REST_MILLIS = 3_000L
    }
}

/** The toasts of the app. A sheet shows them too while it is open. Null in previews and tests. */
val LocalRcToasts = staticCompositionLocalOf<RcToastCenter?> { null }

/** What the bars of the screen at the front keep free for the toasts. */
@Stable
class RcToastInsets {
    private val heights = mutableStateMapOf<Any, Dp>()

    /** Without the inset of the system. */
    val bottom: Dp get() = heights.values.maxOrNull() ?: 0.dp

    internal fun set(owner: Any, height: Dp) {
        heights[owner] = height
    }

    internal fun remove(owner: Any) {
        heights -= owner
    }
}

val LocalRcToastInsets = staticCompositionLocalOf<RcToastInsets?> { null }

/** Keeps toasts above a bar at the bottom of a screen that fills the window. Call it where the bar is drawn. */
@Composable
fun RcToastInset(height: Dp) {
    val insets = LocalRcToastInsets.current ?: return
    val owner = remember { Any() }
    DisposableEffect(insets, height) {
        insets.set(owner, height)
        onDispose { insets.remove(owner) }
    }
}
