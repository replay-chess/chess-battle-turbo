package tech.playchess.replaychess.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing

/** The value that a sheet still shows while it slides away. */
private class Shown<T : Any> {
    var value: T? by mutableStateOf(null)
    var isOpen = false

    /** A new one for every sheet: one that is on its way out never comes back. */
    var number = 0
}

/**
 * A sheet that is open while [value] is not null. The content gets the whole width; [Panel] gives it the usual margins.
 *
 * @param dismissible false: only the buttons in it close it
 */
@Composable
internal fun <T : Any> SheetSlot(
    value: T?,
    onDismiss: () -> Unit,
    title: (T) -> String? = { null },
    dismissible: Boolean = true,
    content: @Composable (T) -> Unit,
) {
    val shown = remember { Shown<T>() }
    if (value != null) {
        if (!shown.isOpen) shown.number++
        shown.value = value
    }
    shown.isOpen = value != null
    val last = shown.value ?: return
    key(shown.number) {
        RcSheet(
            onDismiss = onDismiss,
            title = title(last),
            scrolls = false,
            padded = false,
            dismissible = dismissible,
            open = value != null,
            onGone = { if (!shown.isOpen) shown.value = null },
        ) {
            // One sheet can lead to another, which starts at its own top.
            key(last) { content(last) }
        }
    }
}

/** The inside of a sheet: margins, scrolling, and room for the keyboard and the navigation bar. */
@Composable
internal fun Panel(
    gap: Dp = RcSpacing.sheetGap,
    side: Dp = RcSpacing.sheetPadding,
    content: @Composable ColumnScope.() -> Unit,
) = Column(
    Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        // A lazy list that a screen puts in here must not see an endless height.
        .heightIn(max = AlmostEndless)
        .navigationBarsPadding()
        .imePadding()
        .padding(start = side, end = side, top = RcSpacing.s4, bottom = RcSpacing.sheetPadding),
    verticalArrangement = Arrangement.spacedBy(gap),
    content = content,
)

private val AlmostEndless = 10_000.dp
