package tech.playchess.replaychess.feature.review.shared

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

/**
 * Lets the person choose where a file goes, with the system's own page. [onDone] gets false when it could not be written; it is
 * not called when the person goes back.
 */
@Composable
internal fun rememberSaveFile(type: String, onDone: (Boolean) -> Unit): (name: String, bytes: ByteArray) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var waiting by remember { mutableStateOf<ByteArray?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(type)) { place ->
        val bytes = waiting
        waiting = null
        if (place != null && bytes != null) scope.launch { onDone(context.write(place, bytes)) }
    }
    return { name, bytes ->
        waiting = bytes
        try {
            launcher.launch(name)
        } catch (_: ActivityNotFoundException) {
            onDone(false)
        }
    }
}

private suspend fun Context.write(place: Uri, bytes: ByteArray): Boolean = withContext(Dispatchers.IO) {
    try {
        contentResolver.openOutputStream(place, "wt")?.use { it.write(bytes) } != null
    } catch (_: IOException) {
        false
    } catch (_: SecurityException) {
        false
    }
}
