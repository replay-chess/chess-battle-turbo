package tech.playchess.replaychess.core.board.render

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.util.LruCache
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withTranslation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcPiece
import tech.playchess.replaychess.core.designsystem.generated.RcPieceShadow
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt

internal enum class PieceShade { None, Standing, Lifted }

/** One size of the twelve pieces. [canvas] is the width of a picture in pixels, without its shadow. */
internal data class PieceSize(val canvas: Int, val shade: PieceShade, val density: Float) {
    companion object {
        /** As even or odd as the square, so that the piece stands exactly in its middle. */
        fun of(side: Int, share: Float, shade: PieceShade, density: Float): PieceSize {
            val wanted = (side * share).roundToInt().coerceAtLeast(1)
            return PieceSize(if (wanted % 2 == side % 2 || wanted == 1) wanted else wanted - 1, shade, density)
        }
    }
}

/** A piece with its shadow. The piece itself starts [inset] pixels from the left and the top. */
internal class PiecePicture(val image: ImageBitmap, val inset: Int)

internal class PiecePictures(private val pictures: List<PiecePicture>) {
    operator fun get(piece: Piece): PiecePicture = pictures[requireNotNull(RcPiece.fromFen(piece.fenLetter)).ordinal]

    val bytes: Int get() = pictures.sumOf { it.image.width * it.image.height * 4 }
}

/**
 * The pictures of the boards, drawn once for each size in whole pixels and then only copied. The squares are made at once
 * when they are needed. The pieces take longer: they are made in the background, and the board draws again when they are there.
 */
internal object BoardBitmaps {
    private const val CACHE_BYTES = 40 shl 20

    private val cache = object : LruCache<Any, Any>(CACHE_BYTES) {
        override fun sizeOf(key: Any, value: Any): Int = when (value) {
            is PiecePictures -> value.bytes
            is ImageBitmap -> value.width * value.height * 4
            else -> 0
        }
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val waiting = mutableSetOf<PieceSize>()
    private var arrivals by mutableIntStateOf(0)

    /** For a draw function on the main thread. Null: they are being made, and the drawing runs again when they are ready. */
    fun pieces(resources: Resources, size: PieceSize): PiecePictures? {
        (cache[size] as PiecePictures?)?.let { return it }
        arrivals // Read, so that the drawing depends on it.
        prepare(resources, size)
        return null
    }

    /** Makes the pictures before something draws them. On the main thread. */
    fun prepare(resources: Resources, size: PieceSize) {
        if (cache[size] != null || !waiting.add(size)) return
        scope.launch {
            val pictures = draw(resources, size)
            withContext(Dispatchers.Main) {
                cache.put(size, pictures)
                waiting -= size
                arrivals++
            }
        }
    }

    /**
     * The nearest pictures there are, to be drawn larger or smaller for the few frames until those of [size] are made. Without
     * them a board that changes its size, or a piece that is picked up for the first time, would be empty for a moment.
     */
    fun standIn(size: PieceSize): Pair<PieceSize, PiecePictures>? = cache.snapshot().entries
        .mapNotNull { (key, value) -> if (key is PieceSize && value is PiecePictures) key to value else null }
        .minByOrNull { (other, _) -> abs(other.canvas - size.canvas) + if ((other.shade == PieceShade.None) == (size.shade == PieceShade.None)) 0 else 1_000 }

    /** Waits for the pictures: previews and screenshot tests, which draw one frame only. */
    fun piecesNow(resources: Resources, size: PieceSize): PiecePictures =
        cache[size] as PiecePictures? ?: runBlocking { draw(resources, size) }.also { cache.put(size, it) }

    private suspend fun draw(resources: Resources, size: PieceSize): PiecePictures = withContext(Dispatchers.Default) {
        PiecePictures(RcPiece.entries.map { async { draw(resources, it, size) } }.awaitAll())
    }

    private fun draw(resources: Resources, piece: RcPiece, size: PieceSize): PiecePicture {
        val options = BitmapFactory.Options().apply { inScaled = false }
        val master = requireNotNull(BitmapFactory.decodeResource(resources, piece.res, options)) { "${piece.key} is no picture" }
        val picture = PictureScaler.scale(master, minOf(size.canvas, RcPiece.MASTER_PIXELS))
        val shadow = when (size.shade) {
            PieceShade.None -> null
            PieceShade.Standing -> if (piece.isWhite) RcBoardTokens.whitePieceShadow else RcBoardTokens.blackPieceShadow
            PieceShade.Lifted -> RcBoardTokens.liftedShadow
        }
        val finished = if (shadow == null) PiecePicture(picture.asImageBitmap(), 0) else picture.over(shadow, size.density)
        return finished.also { it.image.prepareToDraw() }
    }

    private fun Bitmap.over(shadow: RcPieceShadow, density: Float): PiecePicture {
        val sigma = shadow.sigma * density
        val y = shadow.y * density
        val inset = ceil(sigma * 3 + abs(y)).toInt()
        val offset = IntArray(2)
        val blurred = extractAlpha(Paint().apply { maskFilter = blur(sigma) }, offset)
        val result = createBitmap(width + 2 * inset, height + 2 * inset)
        Canvas(result).apply {
            val paint = Paint(Paint.FILTER_BITMAP_FLAG).apply { color = shadow.color.toArgb() }
            drawBitmap(blurred, (inset + offset[0]).toFloat(), inset + offset[1] + y, paint)
            drawBitmap(this@over, inset.toFloat(), inset.toFloat(), null)
        }
        return PiecePicture(result.asImageBitmap(), inset)
    }

    /** Two by two squares, the light one first. Repeated four times in both directions they are the board, from both sides. */
    fun squares(palette: BoardPalette, side: Int, density: Float): ImageBitmap {
        val key = Triple(palette.light to palette.dark, side, density)
        (cache[key] as ImageBitmap?)?.let { return it }
        val result = createBitmap(side * 2, side * 2)
        val canvas = Canvas(result)
        for (row in 0..1) {
            for (col in 0..1) {
                canvas.withTranslation((col * side).toFloat(), (row * side).toFloat()) {
                    clipRect(0, 0, side, side)
                    square(if (row == col) palette.light else palette.dark, side.toFloat(), density)
                }
            }
        }
        return result.asImageBitmap().also {
            it.prepareToDraw()
            cache.put(key, it)
        }
    }

    private fun Canvas.square(paint: SquarePaint, side: Float, density: Float) {
        val stops = paint.gradient.colorStops
        drawRect(
            0f,
            0f,
            side,
            side,
            Paint(Paint.DITHER_FLAG).apply {
                shader = LinearGradient(
                    0f,
                    0f,
                    side,
                    side,
                    stops.map { it.second.toArgb() }.toIntArray(),
                    stops.map { it.first }.toFloatArray(),
                    Shader.TileMode.CLAMP,
                )
            },
        )
        // The first shadow of the list lies on top, as in CSS.
        for (shadow in paint.bevel.asReversed()) {
            val x = shadow.x * density
            val y = shadow.y * density
            val far = side
            val frame = Path().apply {
                fillType = Path.FillType.EVEN_ODD
                addRect(-far, -far, side + far, side + far, Path.Direction.CW)
                addRect(RectF(x, y, side + x, side + y), Path.Direction.CW)
            }
            drawPath(
                frame,
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = shadow.color.toArgb()
                    maskFilter = blur(shadow.blur / 2 * density)
                },
            )
        }
    }

    /** A blur with this standard deviation. The system takes a radius and makes radius * 0.57735 + 0.5 of it. */
    private fun blur(sigma: Float): BlurMaskFilter? =
        ((sigma - 0.5f) / 0.57735f).takeIf { it > 0 }?.let { BlurMaskFilter(it, BlurMaskFilter.Blur.NORMAL) }
}
