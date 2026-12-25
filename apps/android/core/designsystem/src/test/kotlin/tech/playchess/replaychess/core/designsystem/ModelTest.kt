package tech.playchess.replaychess.core.designsystem

import org.junit.Test
import tech.playchess.replaychess.core.designsystem.chart.ChartPoint
import tech.playchess.replaychess.core.designsystem.chart.RcRatingPoint
import tech.playchess.replaychess.core.designsystem.chart.distinctInstants
import tech.playchess.replaychess.core.designsystem.chart.graphLine
import tech.playchess.replaychess.core.designsystem.chart.graphX
import tech.playchess.replaychess.core.designsystem.chart.plyAt
import tech.playchess.replaychess.core.designsystem.chart.ratingLine
import tech.playchess.replaychess.core.designsystem.chart.rcSigned
import tech.playchess.replaychess.core.designsystem.component.countdownBeat
import tech.playchess.replaychess.core.designsystem.component.rcCountdown
import tech.playchess.replaychess.core.designsystem.component.rcInitials
import tech.playchess.replaychess.core.designsystem.component.snap
import tech.playchess.replaychess.core.designsystem.generated.RcAvatar
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ModelTest {
    private fun points(vararg pairs: Pair<Long, Int>) = pairs.map { RcRatingPoint(it.first, it.second) }

    @Test
    fun `of two ratings at one moment the later one counts`() {
        assertEquals(
            points(100L to 1215, 200L to 1230, 300L to 1210),
            distinctInstants(points(100L to 1200, 100L to 1215, 200L to 1230, 300L to 1210)),
        )
    }

    @Test
    fun `ratings span the chart and the last highest is the peak`() {
        val line = ratingLine(points(10L to 1200, 0L to 1100, 5L to 1180, 5L to 1200))
        assertEquals(listOf(ChartPoint(0f, 1f), ChartPoint(0.5f, 0f), ChartPoint(1f, 0f)), line.points)
        assertEquals(2, line.peak)
    }

    @Test
    fun `a flat history is a line in the middle and an empty one has no peak`() {
        assertEquals(listOf(0.5f, 0.5f), ratingLine(points(1L to 1500, 2L to 1500)).points.map { it.y })
        assertEquals(listOf(ChartPoint(0.5f, 0.5f)), ratingLine(points(1L to 1500)).points)
        assertEquals(-1, ratingLine(emptyList()).peak)
    }

    @Test
    fun `the eval graph has at most 241 points and always the last one`() {
        for (known in listOf(1, 2, 240, 241, 242, 500, 601)) {
            val shares = List(known) { it * 100f / known }
            val line = graphLine(shares, totalPlies = 600)
            assertTrue(line.size <= 241, "$known makes ${line.size}")
            assertEquals(ChartPoint(graphX(known - 1, 600), 1 - shares.last() / 100), line.last())
        }
        assertEquals(emptyList(), graphLine(emptyList(), 40))
        assertEquals(listOf(0f, 1f), graphLine(listOf(130f, -5f), 1).map { it.y })
    }

    @Test
    fun `a finger on the graph finds its move`() {
        assertEquals(0, plyAt(0f, 40, 40))
        assertEquals(20, plyAt(0.5f, 40, 40))
        assertEquals(39, plyAt(1f, 40, 40))
        assertNull(plyAt(0.9f, 40, 20))
        assertNull(plyAt(0.5f, 0, 0))
        for (total in listOf(1, 2, 17, 80, 240)) {
            for (ply in 0 until total) assertEquals(ply, plyAt((ply + 0.5f) / total, total, total))
        }
    }

    @Test
    fun `numbers with a sign have a real minus`() {
        assertEquals(listOf("+38", "\u221212", "\u00B10"), listOf(38, -12, 0).map(::rcSigned))
    }

    @Test
    fun `countdown texts`() {
        assertEquals(listOf("0:30", "0:05", "0:00", "0:00", "1:05"), listOf(30, 5, 0, -3, 65).map(::rcCountdown))
    }

    @Test
    fun `only the last five seconds beat`() {
        assertEquals(1f, countdownBeat(5_001))
        assertEquals(1f, countdownBeat(0))
        assertEquals(1f, countdownBeat(5_000), 1e-3f)
        assertEquals(1.08f, countdownBeat(2_500), 1e-3f)
    }

    @Test
    fun `initials are the first letters of two words`() {
        assertEquals("K", rcInitials("knightowl_88"))
        assertEquals("PM", rcInitials("  paul   morphy the great "))
        assertEquals("7", rcInitials("_7up"))
        assertEquals("ÉI", rcInitials("élodie иван".replace("и", "i")))
        assertEquals("?", rcInitials(" _ "))
    }

    @Test
    fun `a slider stops at its steps and at its ends`() {
        assertEquals(1400f, snap(1430f, 800f..2200f, 100f))
        assertEquals(800f, snap(10f, 800f..2200f, 100f))
        assertEquals(2200f, snap(9000f, 800f..2200f, 100f))
        assertEquals(0.37f, snap(0.37f, 0f..1f, 0f))
        assertEquals(30f, snap(29f, 5f..30f, 5f))
    }

    @Test
    fun `the same name has the same gradient and all six are used`() {
        assertEquals(RcAvatar.gradient("martin_k"), RcAvatar.gradient("martin_k"))
        assertEquals(6, ('a'..'p').map { RcAvatar.gradient(it.toString()) }.toSet().size)
    }
}
