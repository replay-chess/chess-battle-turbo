package tech.playchess.replaychess.core.realtime.clock

import org.junit.Assert.assertEquals
import org.junit.Test

class MonotonicServerClockTest {
    private var elapsed = 5_000L
    private var wall = 1_000_000L
    private val clock = MonotonicServerClock({ elapsed }, { wall })

    private fun pass(millis: Long) {
        elapsed += millis
        wall += millis
    }

    @Test
    fun `starts at the phone's time`() {
        assertEquals(1_000_000L, clock.nowMillis())
        pass(250)
        assertEquals(1_000_250L, clock.nowMillis())
    }

    @Test
    fun `a change of the phone's clock changes nothing`() {
        wall += 3_600_000
        assertEquals(1_000_000L, clock.nowMillis())
        assertEquals(1_000_000L, clock.deviceMillis())
    }

    @Test
    fun `the seed takes half of the round trip into account`() {
        val sent = clock.deviceMillis()
        pass(100)
        clock.seed(sent, clock.deviceMillis(), serverNow = 1_007_000L)
        // The server wrote 1,007,000 fifty milliseconds ago.
        assertEquals(1_007_050L, clock.nowMillis())
        assertEquals(6_950L, clock.offsetMillis.value)
    }

    @Test
    fun `the first ping replaces the seed and later ones move the offset by a fifth`() {
        clock.seed(1_000_000, 1_000_000, 1_009_000)
        clock.ping(1_000_000, 1_000_040, 1_000_520)
        assertEquals(500L, clock.offsetMillis.value)
        clock.ping(1_001_000, 1_001_040, 1_001_620)
        assertEquals(520L, clock.offsetMillis.value)
    }

    @Test
    fun `a seed after a ping is ignored`() {
        clock.ping(1_000_000, 1_000_000, 1_000_300)
        clock.seed(1_000_000, 1_000_000, 1_009_000)
        assertEquals(300L, clock.offsetMillis.value)
    }

    @Test
    fun `small corrections add up instead of rounding away`() {
        clock.ping(1_000_000, 1_000_000, 1_000_000)
        repeat(60) { clock.ping(1_000_000, 1_000_000, 1_000_002) }
        assertEquals(2L, clock.offsetMillis.value)
    }
}
