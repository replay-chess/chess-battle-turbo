package tech.playchess.replaychess.feature.review.shared

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.toClipEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Copies texts, and knows for a moment which one it was, so that its button can say so. */
internal class Copies(private val scope: CoroutineScope, private val put: suspend (ClipData) -> Unit) {
    var last: String? by mutableStateOf(null)
        internal set

    /** Counts, so that a second copy starts the time again. */
    var count: Int by mutableIntStateOf(0)
        private set

    fun copy(text: String, label: String) {
        scope.launch {
            put(ClipData.newPlainText(label, text))
            last = label
            count++
        }
    }
}

@Composable
internal fun rememberCopies(): Copies {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val copies = remember(clipboard, scope) { Copies(scope) { clipboard.setClipEntry(it.toClipEntry()) } }
    LaunchedEffect(copies.count) {
        delay(COPIED_MILLIS)
        copies.last = null
    }
    return copies
}

private const val COPIED_MILLIS = 2_000L

/** The system's share sheet with a sentence and a link. */
@Composable
internal fun rememberShareLink(): (text: String, url: String) -> Unit {
    val context = LocalContext.current
    return { text, url ->
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "$text $url").putExtra(Intent.EXTRA_TITLE, text)
        try {
            context.startActivity(Intent.createChooser(send, null))
        } catch (_: ActivityNotFoundException) {
            // A device without any app to share with: the link can still be copied.
        }
    }
}
