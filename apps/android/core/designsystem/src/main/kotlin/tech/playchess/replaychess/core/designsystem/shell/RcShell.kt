package tech.playchess.replaychess.core.designsystem.shell

import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import java.util.UUID

/** What a screen puts into the top bar that the shell draws above it. */
@Stable
class RcTopBarState {
    /** Centred title of a detail screen. Null: the bar has only the back button. */
    var title: String? by mutableStateOf(null)

    /** Text of the back button. Null: the name of the screen below. */
    var backLabel: String? by mutableStateOf(null)

    /** What the back button does instead of closing the screen. */
    var onBack: (() -> Unit)? by mutableStateOf(null)

    /** Buttons on the right, instead of the avatar. */
    var actions: (@Composable RowScope.() -> Unit)? by mutableStateOf(null)
}

val LocalRcTopBar = staticCompositionLocalOf { RcTopBarState() }

/**
 * Call it anywhere in a screen with `RouteChrome.Detail` or `TabRoot`:
 *
 * ```
 * RcTopBarContent(title = "Mistake Bank", actions = { RcIconButton(RcIcon.Search, "Search") { … } })
 * ```
 *
 * @param onBack asks something before the screen closes, such as "Leave Without Saving?". Only for the button of the bar: give
 *   the same to a `BackHandler`
 */
@Composable
fun RcTopBarContent(
    title: String? = null,
    backLabel: String? = null,
    onBack: (() -> Unit)? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
) {
    val bar = LocalRcTopBar.current
    val latestActions by rememberUpdatedState(actions)
    val hasActions = actions != null
    val latestBack by rememberUpdatedState(onBack)
    val hasBack = onBack != null
    DisposableEffect(bar, title, backLabel, hasActions, hasBack) {
        bar.title = title
        bar.backLabel = backLabel
        bar.onBack = if (hasBack) ({ latestBack?.invoke() }) else null
        bar.actions = if (hasActions) ({ latestActions?.invoke(this) }) else null
        onDispose {
            bar.title = null
            bar.backLabel = null
            bar.onBack = null
            bar.actions = null
        }
    }
}

/** Kinds of a toast (`05` section 8). [millis]: how long it stays, unless the toast says otherwise. */
enum class RcToastKind(val millis: Long) {
    Success(3_000),
    Info(3_000),
    Warning(8_000),
    Error(8_000),
    Achievement(6_000),
    Undo(6_000),
}

/** Toasts take turns: when several come at once, each is seen ([RcToastCenter]). */
data class RcToast(
    val text: String,
    val kind: RcToastKind = RcToastKind.Info,
    val actionLabel: String? = null,
    /**
     * What it is about. The next one with the same id takes its place, whether it is shown or still waits: `"chl:K3F9QX"`, or
     * `"game"` for everything that a game says about the last move. Without an id the same words replace each other, and a
     * message with a button stands for itself.
     */
    val id: String = if (actionLabel == null) "$kind:$text" else "action:${UUID.randomUUID()}",
    /** How long it stays on the screen. */
    val millis: Long = kind.millis,
    val onAction: (() -> Unit)? = null,
) {
    constructor(text: String, kind: RcToastKind, actionLabel: String?, onAction: (() -> Unit)?) :
        this(text = text, kind = kind, actionLabel = actionLabel, millis = kind.millis, onAction = onAction)
}

/** A question with one or two answers. */
data class RcDialog(
    val title: String,
    val text: String,
    val confirmLabel: String,
    val onConfirm: () -> Unit,
    /** Null: only the confirm button. */
    val dismissLabel: String? = "Cancel",
    val onDismiss: () -> Unit = {},
    /** Something that cannot be undone: a red button. */
    val destructive: Boolean = false,
    /** False: a tap outside or Back does not close it. */
    val dismissible: Boolean = true,
)

/** Things that float over every screen. The shell shows one of each kind at a time; toasts take turns. */
interface RcOverlays {
    fun toast(toast: RcToast)

    /** The thing that a toast was about is over: a challenge was taken back. */
    fun closeToast(id: String) {}

    fun dialog(dialog: RcDialog)

    /**
     * A bottom sheet with the margins and the scrolling of `RcSheet`. [title] is shown in capitals; null: only the grabber and the
     * close button. The content closes it with [closeSheet].
     */
    fun sheet(title: String?, content: @Composable () -> Unit)

    /** The same. With [scrolls] false the content, such as a lazy list, scrolls itself and sets its own margins. */
    fun sheet(title: String?, scrolls: Boolean, content: @Composable () -> Unit) = sheet(title, content)

    fun closeSheet()

    /** Closes the toasts, the dialog and the sheet. */
    fun clear()
}

val LocalRcOverlays = staticCompositionLocalOf<RcOverlays> { error("LocalRcOverlays is only set inside the app shell") }
