package tech.playchess.replaychess.core.realtime.clock

import android.os.SystemClock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import tech.playchess.replaychess.core.data.service.ServerClock
import kotlin.math.roundToLong

/**
 * Server time from the clock that counts since the phone was started (`03` section 10.1, a port of `serverClock.ts`). It is
 * tied to the wall clock once, when the app starts, so changing the phone's time during a game changes nothing.
 */
internal class MonotonicServerClock(
    private val elapsedMillis: () -> Long = SystemClock::elapsedRealtime,
    wallMillis: () -> Long = System::currentTimeMillis,
) : ServerClock {
    private val wallAtStart = wallMillis() - elapsedMillis()
    private val offset = MutableStateFlow(0L)

    /** Kept as a fraction, so that many small corrections do not get lost in rounding. */
    private var exactOffset = 0.0
    private var pinged = false

    override val offsetMillis: StateFlow<Long> = offset.asStateFlow()

    override fun deviceMillis(): Long = wallAtStart + elapsedMillis()

    override fun nowMillis(): Long = deviceMillis() + offset.value

    @Synchronized
    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) {
        if (!pinged) set(sample(sentAt, receivedAt, serverNow))
    }

    @Synchronized
    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) {
        val sample = sample(sentAt, receivedAt, serverNow)
        set(if (pinged) exactOffset + SMOOTHING * (sample - exactOffset) else sample)
        pinged = true
    }

    /** The answer was written half a round trip before it arrived. */
    private fun sample(sentAt: Long, receivedAt: Long, serverNow: Long): Double =
        serverNow + (receivedAt - sentAt) / 2.0 - receivedAt

    private fun set(value: Double) {
        exactOffset = value
        offset.value = value.roundToLong()
    }

    private companion object {
        const val SMOOTHING = 0.2
    }
}
