package tech.playchess.replaychess.core.board.render

import android.graphics.Bitmap
import kotlin.math.abs
import kotlin.math.log2

/**
 * Makes a picture smaller without the jagged edges of the system's scaling, which looks at four pixels only. Halving is
 * exact with four pixels, so the picture first gets the nearest size that is [size] doubled a few times, and is then halved
 * down to it. The system does this in about 3 ms for a piece; the same quality in Kotlin takes some hundred.
 */
internal object PictureScaler {
    fun scale(picture: Bitmap, size: Int): Bitmap {
        require(size > 0) { "A picture needs a size" }
        return steps(picture.width, size).fold(picture) { source, side -> Bitmap.createScaledBitmap(source, side, side, true) }
    }

    /** The sizes on the way from [from] to [size]. The first is at most 1.42 times larger or smaller than [from]. */
    fun steps(from: Int, size: Int): List<Int> {
        if (size == from) return emptyList()
        if (size > from) return listOf(size)
        val doublings = generateSequence(0) { it + 1 }.takeWhile { size shl it <= from * 2 }
            .minBy { abs(log2((size shl it).toDouble() / from)) }
        return (doublings downTo 0).map { size shl it }
    }
}
