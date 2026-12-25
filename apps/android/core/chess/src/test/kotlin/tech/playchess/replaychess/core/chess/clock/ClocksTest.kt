package tech.playchess.replaychess.core.chess.clock

import kotlinx.serialization.json.Json
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.long
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.string
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** `packages/game-core/test/clock.test.ts` and the `clocks` vectors. */
class ClocksTest {
    private fun charge(
        clocks: Clocks,
        now: Long,
        isPremove: Boolean = false,
        roundTrip: Double = 0.0,
    ) = MoveClock.charge(clocks, Side.WHITE, now, 300_000, 3_000, isPremove, roundTrip)

    private fun credit(roundTrip: Double, used: Long = 0, initial: Long = 300_000, isPremove: Boolean = false) =
        MoveClock.lagCredit(isPremove, roundTrip, used, initial)

    @Test
    fun `a move costs its time and brings the increment`() {
        val paid = assertIs<MoveClock.Charge.Paid>(charge(Clocks(100_000, 90_000, Side.WHITE, 1_000), 6_000))
        assertEquals(5_000, paid.spentMillis)
        assertEquals(98_000, paid.clockMillis)
        assertEquals(Clocks(98_000, 90_000, Side.BLACK, 6_000), paid.clocks)
    }

    @Test
    fun `lag credit is half the round trip with two limits`() {
        assertEquals(100, credit(200.0))
        assertEquals(250, credit(2_000.0))
        assertEquals(100, credit(2_000.0, used = 2_900, initial = 60_000))
        assertEquals(0, credit(2_000.0, used = 3_000, initial = 60_000))
        assertEquals(220, credit(441.8))
        assertEquals(0, credit(400.0, isPremove = true))
        val paid = assertIs<MoveClock.Charge.Paid>(charge(Clocks(100_000, 90_000, Side.WHITE, 0), 1_000, roundTrip = 300.0))
        assertEquals(850L to 150L, paid.spentMillis to paid.lagCreditMillis)
    }

    @Test
    fun `a premove costs at least 100 ms`() {
        val paid = assertIs<MoveClock.Charge.Paid>(
            charge(Clocks(100_000, 90_000, Side.WHITE, 5_000), 5_010, isPremove = true, roundTrip = 400.0),
        )
        assertEquals(100L to 0L, paid.spentMillis to paid.lagCreditMillis)
    }

    @Test
    fun `a move that uses all the time flags`() {
        val clocks = Clocks(2_000, 90_000, Side.WHITE, 0)
        assertIs<MoveClock.Charge.Flagged>(charge(clocks, 2_000))
        assertIs<MoveClock.Charge.Paid>(charge(clocks, 1_999))
    }

    @Test
    fun `what is left, stopping, the flag, the round trip and the time per move`() {
        val clocks = Clocks(10_000, 20_000, Side.BLACK, 1_000)
        assertEquals(15_000, clocks.remaining(Side.BLACK, 6_000))
        assertEquals(10_000, clocks.remaining(Side.WHITE, 6_000))
        assertEquals(0, clocks.remaining(Side.BLACK, 100_000))
        assertEquals(Clocks(10_000, 15_000, null, 6_000), clocks.stopped(6_000))
        assertEquals(21_000, clocks.flagAt)
        assertEquals(170.0, MoveClock.smoothRoundTrip(150.0, 250.0))
        assertEquals(90.0, MoveClock.smoothRoundTrip(null, 90.0))
        assertEquals(
            listOf(0L, 0L, 12_000L, 22_000L),
            MoveClock.spentPerMove(listOf(300_000, 300_000, 290_000, 280_000), 300_000, 2_000),
        )
    }

    @Test
    fun `texts of the vectors`() {
        for (case in Fixtures.vectors.objects("clocks")) {
            val millis = case.long("ms")
            assertEquals(case.string("clock"), ClockText.clock(millis), "$millis")
            assertEquals(case.string("countdown"), ClockText.countdown(millis), "$millis")
        }
        assertEquals("1:02:05", ClockText.clock(3_725_000))
        assertEquals("0:09.9", ClockText.clock(9_960))
        assertEquals("0:00", ClockText.clock(-5))
        assertEquals("0:30", ClockText.countdown(29_100))
    }

    @Test
    fun `colours at 60 and 20 seconds`() {
        assertEquals(ClockTone.NORMAL, ClockText.tone(60_001, true))
        assertEquals(ClockTone.AMBER, ClockText.tone(60_000, true))
        assertEquals(ClockTone.AMBER, ClockText.tone(20_001, true))
        assertEquals(ClockTone.RED, ClockText.tone(20_000, true))
        assertEquals(ClockTone.NORMAL, ClockText.tone(5_000, false))
        assertEquals(ClockTone.ZERO, ClockText.tone(0, false))
    }

    @Test
    fun `the names of the socket`() {
        val clocks = Clocks(1, 2, Side.BLACK, 3)
        assertEquals("""{"w":1,"b":2,"run":"b","at":3}""", Json.encodeToString(clocks))
        assertEquals(clocks.copy(running = null), Json.decodeFromString("""{"w":1,"b":2,"run":null,"at":3}"""))
    }
}
