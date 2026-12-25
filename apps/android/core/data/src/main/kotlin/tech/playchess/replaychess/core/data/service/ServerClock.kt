package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.StateFlow

/** The server's time on this phone (`03` section 10.1). It never jumps when someone changes the phone's clock. */
interface ServerClock {
    /** Server time now, in epoch milliseconds. Use it for every countdown and deadline. */
    fun nowMillis(): Long

    /** Milliseconds to add to the phone's time. */
    val offsetMillis: StateFlow<Long>

    /**
     * A first guess from an HTTP answer that carries the server's time. Ignored once a ping was measured.
     *
     * @param sentAt and [receivedAt] from [deviceMillis]
     */
    fun seed(sentAt: Long, receivedAt: Long, serverNow: Long)

    /** One answered socket ping. */
    fun ping(sentAt: Long, receivedAt: Long, serverNow: Long)

    /** The phone's time that [seed] and [ping] measure with: it counts on evenly, also in deep sleep. */
    fun deviceMillis(): Long
}
