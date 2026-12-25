package tech.playchess.replaychess.core.realtime.fixture

import android.os.SystemClock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import tech.playchess.replaychess.core.data.service.ServerClock

/**
 * Stands still at the time of the scenario, so that every picture of a screen is the same. It runs from there on once a script
 * is played in which something happens: the clocks of a game must go down.
 */
internal class FixtureClock(private val start: Long, private val elapsed: () -> Long = SystemClock::elapsedRealtime) : ServerClock {
    @Volatile
    private var startedAt: Long? = null

    override val offsetMillis: StateFlow<Long> = MutableStateFlow(start - elapsed()).asStateFlow()

    override fun deviceMillis(): Long = elapsed()

    override fun nowMillis(): Long = start + (startedAt?.let { elapsed() - it } ?: 0)

    fun run() {
        if (startedAt == null) startedAt = elapsed()
    }

    /** The answers of a scenario say its own time. */
    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
}
