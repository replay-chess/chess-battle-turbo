package tech.playchess.replaychess.feature.settings.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing

/** The one sheet that a page has open, and what it is about. It stays drawn until it has slid away. */
@Stable
internal class SheetHost<T : Any> {
    var item by mutableStateOf<T?>(null)
        private set
    var isOpen by mutableStateOf(false)
        private set

    fun show(item: T) {
        this.item = item
        isOpen = true
    }

    /** Slides it away. */
    fun close() {
        isOpen = false
    }

    fun gone() {
        item = null
        isOpen = false
    }
}

/** @param locked something is being done: only the end of it closes the sheet */
@Composable
internal fun <T : Any> HostedSheet(
    host: SheetHost<T>,
    title: (T) -> String,
    locked: Boolean = false,
    onGone: () -> Unit = {},
    content: @Composable ColumnScope.(T) -> Unit,
) {
    val item = host.item ?: return
    val gone = {
        host.gone()
        onGone()
    }
    RcSheet(onDismiss = gone, title = title(item), dismissible = !locked, open = host.isOpen, onGone = gone) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) { content(item) }
    }
}

/** The server's time while the screen is in view, again and again. Null [everyMillis]: it stands still. */
@Composable
internal fun rememberServerNow(everyMillis: Long?): State<Long> {
    val clock = LocalAppServices.current.clock
    val now = remember(clock) { mutableLongStateOf(clock.nowMillis()) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(clock, everyMillis, owner) {
        if (everyMillis == null) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now.longValue = clock.nowMillis()
                delay(everyMillis)
            }
        }
    }
    return now
}
