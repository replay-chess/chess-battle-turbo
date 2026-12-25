package tech.playchess.replaychess.feature.profile.edit

import android.graphics.Bitmap
import android.graphics.Rect
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonRow
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSlider
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ui.onPage
import kotlin.math.roundToInt

private val LargestBox = 420.dp
private const val HEIGHT_SHARE = 0.6f
private const val OUTSIDE = 0.65f

/** The part that others will see: drag and pinch, or the slider and the actions of TalkBack. */
@Composable
internal fun PhotoCropper(photo: Bitmap, onUse: (Rect) -> Unit, onCancel: () -> Unit) =
    BoxWithConstraints(Modifier.fillMaxSize().background(RcTheme.colors.bg), contentAlignment = Alignment.TopCenter) {
        val side = minOf(maxWidth - RcSpacing.screenMargin * 2, maxHeight * HEIGHT_SHARE, LargestBox)
        val box = with(LocalDensity.current) { side.toPx() }
        var crop by remember(photo, box) { mutableStateOf(SquareCrop(Size(photo.width.toFloat(), photo.height.toFloat()), box)) }
        Column(
            Modifier.verticalScroll(rememberScrollState()).onPage(LargestBox + RcSpacing.screenMargin * 2).padding(vertical = RcSpacing.s16),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        ) {
            RcText(
                "Drag and pinch to choose what others see.", RcTextRole.ButtonSecondary,
                color = RcTheme.colors.textSoft, textAlign = TextAlign.Center,
            )
            CropBox(photo, crop, Modifier.size(side)) { crop = it(crop) }
            RcSlider(
                crop.zoom, { crop = crop.zoomed(it) }, 1f..SquareCrop.MAX_ZOOM, "Zoom",
                Modifier.fillMaxWidth(), step = 0.1f, valueText = { "${(it * 100).roundToInt()} percent" },
            )
            RcButtonRow(Modifier.fillMaxWidth()) {
                RcButton("Cancel", onCancel, variant = RcButtonVariant.Secondary, size = RcButtonSize.Large)
                RcButton("Use Photo", { onUse(crop.square) }, Modifier.testTag("photo-use"), size = RcButtonSize.Large)
            }
        }
    }

@Composable
private fun CropBox(photo: Bitmap, crop: SquareCrop, modifier: Modifier, onChange: ((SquareCrop) -> SquareCrop) -> Unit) {
    val image = remember(photo) { photo.asImageBitmap() }
    val dim = RcTheme.colors.bg.copy(alpha = OUTSIDE)
    val line = RcTheme.colors.text
    fun nudge(name: String, x: Int, y: Int) = CustomAccessibilityAction(name) {
        onChange { it.movedTo(it.offset + Offset(x * it.box / 8, y * it.box / 8)) }
        true
    }
    Canvas(
        modifier
            .clipToBounds()
            .pointerInput(photo) {
                detectTransformGestures { _, pan, zoom, _ -> onChange { now -> now.zoomed(now.zoom * zoom).let { it.movedTo(it.offset + pan) } } }
            }
            .semantics {
                contentDescription = "Photo"
                customActions = listOf(nudge("Move Left", -1, 0), nudge("Move Right", 1, 0), nudge("Move Up", 0, -1), nudge("Move Down", 0, 1))
            },
    ) {
        val shown = crop.shown
        val corner = Offset((size.width - shown.width) / 2 + crop.offset.x, (size.height - shown.height) / 2 + crop.offset.y)
        drawImage(
            image,
            dstOffset = IntOffset(corner.x.roundToInt(), corner.y.roundToInt()),
            dstSize = IntSize(shown.width.roundToInt(), shown.height.roundToInt()),
            filterQuality = FilterQuality.Medium,
        )
        // A circle everywhere in the app: what is outside of it is dimmed.
        val circle = Path().apply { addOval(androidx.compose.ui.geometry.Rect(Offset.Zero, size)) }
        clipPath(circle, ClipOp.Difference) { drawRect(dim) }
        drawPath(circle, line, style = Stroke(RcStroke.hairline.toPx()))
    }
}
