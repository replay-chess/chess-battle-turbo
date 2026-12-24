package tech.playchess.replaychess.shell

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast

/** What floats over the screens now. [OverlayHost] draws it. */
@Stable
internal class OverlayState : RcOverlays {
    /** A new number for every toast, so that the same text twice starts a new timer. */
    class ShownToast(val toast: RcToast, val number: Int, val millis: Long)

    class ShownSheet(val title: String?, val content: @Composable () -> Unit)

    private var count = 0

    var toast: ShownToast? by mutableStateOf(null)
        private set
    var dialog: RcDialog? by mutableStateOf(null)
        private set
    var sheet: ShownSheet? by mutableStateOf(null)
        private set

    override fun toast(toast: RcToast) = toast(toast, toast.kind.millis)

    /** An invitation of a friend stays longer than others of its kind. */
    fun toast(toast: RcToast, millis: Long) {
        this.toast = ShownToast(toast, ++count, millis)
    }

    override fun dialog(dialog: RcDialog) {
        this.dialog = dialog
    }

    override fun sheet(title: String?, content: @Composable () -> Unit) {
        sheet = ShownSheet(title, content)
    }

    override fun closeSheet() {
        sheet = null
    }

    override fun clear() {
        toast = null
        dialog = null
        sheet = null
    }

    fun closeToast(shown: ShownToast) {
        if (toast === shown) toast = null
    }

    fun closeDialog() {
        dialog = null
    }
}
