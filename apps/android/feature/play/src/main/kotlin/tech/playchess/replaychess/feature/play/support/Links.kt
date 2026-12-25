package tech.playchess.replaychess.feature.play.support

import android.content.ClipData
import android.content.ClipDescription
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Without "https://". */
internal fun shownAddress(url: String): String = url.substringAfter("://")

/** A link that can be read and copied: the address in a box and a button beside it, or below it with very large text. */
@Composable
internal fun LinkField(url: String, modifier: Modifier = Modifier) {
    val copy = rememberCopyLink()
    // Counts the copies, so that a second one starts the time again.
    var copies by remember { mutableIntStateOf(0) }
    LaunchedEffect(copies) {
        if (copies > 0) {
            delay(COPIED_MILLIS)
            copies = 0
        }
    }
    val address = @Composable { place: Modifier ->
        Box(
            place
                .heightIn(min = RcSize.input)
                .background(RcTheme.colors.surface)
                .border(RcStroke.hairline, RcTheme.colors.borderInput)
                .padding(horizontal = RcSpacing.inputPadding)
                .clearAndSetSemantics { contentDescription = "Link, ${shownAddress(url)}" },
            contentAlignment = Alignment.CenterStart,
        ) {
            BasicText(
                shownAddress(url),
                style = RcTheme.type.style(RcTextRole.MoveReview).copy(color = RcTheme.colors.text),
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
        }
    }
    val button = @Composable { place: Modifier ->
        RcButton(
            if (copies > 0) "Copied" else "Copy Link",
            onClick = {
                copy(url)
                copies++
            },
            modifier = place.testTag("copy-link"),
            variant = RcButtonVariant.Secondary,
            icon = if (copies > 0) RcIcon.Selected else RcIcon.CopyLink,
        )
    }
    if (isLargeText()) {
        Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8)) {
            address(Modifier.fillMaxWidth())
            button(Modifier.fillMaxWidth())
        }
    } else {
        Row(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterVertically) {
            address(Modifier.weight(1f))
            button(Modifier)
        }
    }
}

private const val COPIED_MILLIS = 2_600L

/** Puts a link on the clipboard. From Android 13 on the system says so itself. */
@Composable
internal fun rememberCopyLink(): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val overlays = LocalRcOverlays.current
    return { url ->
        scope.launch { clipboard.setClipEntry(ClipEntry(ClipData("Link", arrayOf(ClipDescription.MIMETYPE_TEXT_PLAIN), ClipData.Item(url)))) }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) overlays.toast(RcToast("Link copied.", RcToastKind.Success))
    }
}

/** The system's share sheet with a sentence and a link. */
@Composable
internal fun rememberShareLink(): (text: String, url: String) -> Unit {
    val context = LocalContext.current
    return { text, url ->
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "$text $url").putExtra(Intent.EXTRA_TITLE, text)
        context.startActivity(Intent.createChooser(send, null))
    }
}

/** The link as a picture for another phone's camera. Always dark on white: many cameras do not read it the other way round. */
@Composable
internal fun QrCode(url: String, modifier: Modifier = Modifier) {
    val picture by produceState<ImageBitmap?>(null, url) { value = withContext(Dispatchers.Default) { qrPicture(url) } }
    Row(
        modifier.clearAndSetSemantics { contentDescription = "QR code of the link. Another phone can scan it to join." },
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.size(QR_SIDE).border(RcStroke.hairline, RcTheme.colors.border)) {
            val code = picture
            if (code == null) {
                RcSkeleton(Modifier.size(QR_SIDE))
            } else {
                Image(code, contentDescription = null, modifier = Modifier.size(QR_SIDE), filterQuality = FilterQuality.None)
            }
        }
        RcText("Scan to join on another phone.", RcTextRole.Ui, Modifier.weight(1f), color = RcTheme.colors.textSoft)
    }
}

private val QR_SIDE = 112.dp

/** One pixel per module, with a white margin of two. */
private fun qrPicture(text: String): ImageBitmap {
    val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 2)
    val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints)
    val pixels = IntArray(code.width * code.height) { at ->
        if (code.get(at % code.width, at / code.width)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
    }
    return Bitmap.createBitmap(pixels, code.width, code.height, Bitmap.Config.ARGB_8888).asImageBitmap()
}
