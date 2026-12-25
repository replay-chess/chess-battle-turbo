package tech.playchess.replaychess.core.realtime.user

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton

/** What an open screen takes care of by itself, so that no message about it slides in from above. */
@Singleton
class HandledHere @Inject constructor() {
    private val counts = ConcurrentHashMap<String, Int>()

    /** The share screen of a friend challenge shows itself that the friend accepted or declined. */
    fun challenge(code: String): AutoCloseable = open("challenge:$code")

    /** The arena is on the screen and shows the pairing. */
    fun arena(slug: String): AutoCloseable = open("arena:$slug")

    internal fun queue(): AutoCloseable = open("queue")

    internal fun hasChallenge(code: String): Boolean = counts.containsKey("challenge:$code")

    internal fun hasArena(slug: String): Boolean = counts.containsKey("arena:$slug")

    internal val hasQueue: Boolean get() = counts.containsKey("queue")

    private fun open(what: String): AutoCloseable {
        counts.merge(what, 1, Int::plus)
        val closed = AtomicBoolean()
        return AutoCloseable {
            if (closed.compareAndSet(false, true)) counts.computeIfPresent(what) { _, count -> (count - 1).takeIf { it > 0 } }
        }
    }
}
