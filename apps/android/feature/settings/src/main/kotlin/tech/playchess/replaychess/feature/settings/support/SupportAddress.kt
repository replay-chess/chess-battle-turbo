package tech.playchess.replaychess.feature.settings.support

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.core.net.toUri
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Compliance U4: the address people can write to, shown as it is wherever help is offered. */
internal const val SUPPORT_EMAIL = "hello@playchess.tech"

/** The address as a link that opens the mail app. A long press copies it, and so does a phone without a mail app. */
@Composable
internal fun SupportMailLink(modifier: Modifier = Modifier, subject: String? = null) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val overlays = LocalRcOverlays.current
    val scope = rememberCoroutineScope()
    val copy: () -> Unit = {
        scope.launch {
            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Email address", SUPPORT_EMAIL)))
            overlays.toast(RcToast("Address copied", RcToastKind.Success))
        }
    }
    val write = {
        val query = subject?.let { "?subject=${Uri.encode(it)}" }.orEmpty()
        try {
            context.startActivity(Intent(Intent.ACTION_SENDTO, "mailto:$SUPPORT_EMAIL$query".toUri()))
        } catch (_: ActivityNotFoundException) {
            copy()
        }
    }
    Box(
        modifier
            .testTag("support-mail")
            .combinedClickable(role = Role.Button, onLongClickLabel = "Copy the address", onLongClick = copy, onClick = write)
            .heightIn(min = RcSize.touchTarget)
            .semantics { contentDescription = "Write to $SUPPORT_EMAIL" },
        contentAlignment = Alignment.CenterStart,
    ) {
        RcText(AnnotatedString(SUPPORT_EMAIL, SpanStyle(textDecoration = TextDecoration.Underline)), RcTextRole.Body, color = RcTheme.colors.text)
    }
}
