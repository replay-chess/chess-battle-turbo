package tech.playchess.replaychess.core.designsystem.chart

import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max

/** A rating at one moment. [time] in seconds or milliseconds: only the distances count. */
data class RcRatingPoint(val time: Long, val rating: Int)

/** A point of a drawing, 0 to 1 in both directions, y downwards. */
data class ChartPoint(val x: Float, val y: Float)

/** In the order of time. Of two points at the same moment the later one of the list counts. */
internal fun distinctInstants(input: List<RcRatingPoint>): List<RcRatingPoint> {
    val points = input.sortedBy { it.time }
    return points.filterIndexed { index, point -> index == points.lastIndex || points[index + 1].time != point.time }
}

internal class RatingLine(val points: List<ChartPoint>, val peak: Int)

/** The line of a rating chart, `chartPoints` of the web. The peak is the latest of the highest points. */
internal fun ratingLine(input: List<RcRatingPoint>): RatingLine {
    val points = distinctInstants(input)
    if (points.isEmpty()) return RatingLine(emptyList(), -1)
    val firstTime = points.first().time
    val lastTime = points.last().time
    val low = points.minOf { it.rating }
    val high = points.maxOf { it.rating }
    val line = points.map { point ->
        ChartPoint(
            x = if (lastTime == firstTime) 0.5f else (point.time - firstTime).toFloat() / (lastTime - firstTime),
            y = if (high == low) 0.5f else 1f - (point.rating - low).toFloat() / (high - low),
        )
    }
    return RatingLine(line, points.indexOfLast { it.rating == high })
}

/** "+38", "−12" or "±0", with a real minus. */
fun rcSigned(number: Int): String = when {
    number > 0 -> "+$number"
    number < 0 -> "−${abs(number)}"
    else -> "±0"
}

/** A move of the viewer that is worth a line in the eval graph. [ply] counts from 0. */
data class RcGraphTick(val ply: Int, val grade: RcMoveGrade) {
    companion object {
        /** The grades that get a line. */
        val Grades = setOf(RcMoveGrade.Brilliant, RcMoveGrade.Inaccuracy, RcMoveGrade.Mistake, RcMoveGrade.Miss, RcMoveGrade.Blunder)
    }
}

internal const val GRAPH_MAX_POINTS = 240

/** Position [k] (0 is the start, [totalPlies] the end) on a graph 1 wide. */
internal fun graphX(k: Int, totalPlies: Int): Float = if (totalPlies > 0) k.coerceIn(0, totalPlies).toFloat() / totalPlies else 0f

/** The line of the eval graph, `graphOf` of the web: at most 240 points and always the last known one. */
internal fun graphLine(shares: List<Float>, totalPlies: Int): List<ChartPoint> {
    val known = shares.size
    val step = max(1, ceil(known / GRAPH_MAX_POINTS.toDouble()).toInt())
    val line = (0 until known step step).map { k -> ChartPoint(graphX(k, totalPlies), down(shares[k])) }
    val last = known - 1
    return if (known > 0 && last % step != 0) line + ChartPoint(graphX(last, totalPlies), down(shares[last])) else line
}

private fun down(share: Float): Float = 1f - share.coerceIn(0f, 100f) / 100f

/** The move under a finger at [x] (0 to 1). Null when that move has no grade yet. */
internal fun plyAt(x: Float, totalPlies: Int, gradedPlies: Int): Int? {
    if (totalPlies <= 0) return null
    val ply = (x * totalPlies).toInt().coerceIn(0, totalPlies - 1)
    return ply.takeIf { it < gradedPlies }
}
