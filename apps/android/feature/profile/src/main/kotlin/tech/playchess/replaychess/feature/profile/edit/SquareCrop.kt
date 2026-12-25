package tech.playchess.replaychess.feature.profile.edit

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.core.graphics.createBitmap
import java.io.ByteArrayOutputStream
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Which square of a picture stays: a zoom from 1 (the short side fills the square), and how far the picture was moved, in
 * pixels of the [box] on the screen.
 *
 * @param size of the picture in its own pixels
 */
internal data class SquareCrop(val size: Size, val box: Float, val zoom: Float = 1f, val offset: Offset = Offset.Zero) {
    private val scale get() = box / min(size.width, size.height).coerceAtLeast(1f) * zoom

    /** The picture on the screen. */
    val shown: Size get() = Size(size.width * scale, size.height * scale)

    /** The middle of the square stays where it is. */
    fun zoomed(to: Float): SquareCrop {
        val next = to.coerceIn(1f, MAX_ZOOM)
        return copy(zoom = next).movedTo(offset * (next / zoom))
    }

    /** The square never shows an empty edge. */
    fun movedTo(next: Offset): SquareCrop {
        val x = ((shown.width - box) / 2).coerceAtLeast(0f)
        val y = ((shown.height - box) / 2).coerceAtLeast(0f)
        return copy(offset = Offset(next.x.coerceIn(-x, x), next.y.coerceIn(-y, y)))
    }

    /** The square in the pixels of the picture. */
    val square: Rect
        get() {
            val side = (box / scale).roundToInt().coerceIn(1, min(size.width, size.height).toInt())
            val left = ((size.width - side) / 2 - offset.x / scale).roundToInt().coerceIn(0, size.width.toInt() - side)
            val top = ((size.height - side) / 2 - offset.y / scale).roundToInt().coerceIn(0, size.height.toInt() - side)
            return Rect(left, top, left + side, top + side)
        }

    companion object {
        const val MAX_ZOOM = 5f
    }
}

/** 256 × 256, the size of an avatar, without the place and the camera of the original. */
internal fun Bitmap.avatar(square: Rect): Bitmap {
    var part = Bitmap.createBitmap(this, square.left, square.top, square.width(), square.height())
    // Halving keeps thin lines that one big step would drop.
    while (part.width >= 2 * AVATAR_SIDE) part = Bitmap.createScaledBitmap(part, part.width / 2, part.height / 2, true)
    val result = createBitmap(AVATAR_SIDE, AVATAR_SIDE)
    Canvas(result).apply {
        // Behind a transparent picture.
        drawColor(Color.WHITE)
        drawBitmap(part, null, Rect(0, 0, AVATAR_SIDE, AVATAR_SIDE), Paint(Paint.FILTER_BITMAP_FLAG))
    }
    return result
}

internal fun Bitmap.jpeg(): ByteArray = ByteArrayOutputStream().also { compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }.toByteArray()

private const val AVATAR_SIDE = 256
private const val JPEG_QUALITY = 88
