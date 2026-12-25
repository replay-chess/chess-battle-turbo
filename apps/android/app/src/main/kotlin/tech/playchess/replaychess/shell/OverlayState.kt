package tech.playchess.replaychess.shell

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import tech.playchess.replaychess.core.designsystem.component.RcDialogWindow
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastCenter

/** What the screens ask the shell to show over them. [Overlays] draws the dialog and the sheet. */
@Stable
internal class OverlayState(val toasts: RcToastCenter = RcToastCenter()) : RcOverlays {
    class ShownSheet(val title: String?, val scrolls: Boolean, val content: @Composable () -> Unit)

    var dialog: RcDialog? by mutableStateOf(null)
        private set
    var sheet: ShownSheet? by mutableStateOf(null)
        private set

    override fun toast(toast: RcToast) = toasts.show(toast)

    override fun closeToast(id: String) = toasts.close(id)

    override fun dialog(dialog: RcDialog) {
        this.dialog = dialog
    }

    override fun sheet(title: String?, content: @Composable () -> Unit) = sheet(title, scrolls = true, content)

    override fun sheet(title: String?, scrolls: Boolean, content: @Composable () -> Unit) {
        sheet = ShownSheet(title, scrolls, content)
    }

    override fun closeSheet() {
        sheet = null
    }

    override fun clear() {
        toasts.closeAll()
        dialog = null
        sheet = null
    }

    fun closeDialog() {
        dialog = null
    }
}

@Composable
internal fun Overlays(state: OverlayState) {
    SheetSlot(state.sheet, onDismiss = state::closeSheet, title = { it.title }) { sheet ->
        if (sheet.scrolls) Panel { sheet.content() } else sheet.content()
    }
    state.dialog?.let { dialog -> RcDialogWindow(dialog, onClose = state::closeDialog) }
}
