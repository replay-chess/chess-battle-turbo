package tech.playchess.replaychess.core.realtime.connection

/**
 * Finds out after a reconnect whether events for this user were lost (port of `shouldResync`). Every such event carries a
 * number, `useq`, and the greeting of the server tells the last one it sent.
 */
internal class UserFeed {
    private var bootId: String? = null
    private var last = 0L

    fun onEvent(useq: Long) {
        last = maxOf(last, useq)
    }

    /** True when something may be missing: the server was restarted, or it sent more than we heard. */
    fun onHello(bootId: String, useq: Long): Boolean {
        val before = this.bootId
        val lost = before != null && (before != bootId || useq > last)
        this.bootId = bootId
        last = if (before == bootId) maxOf(last, useq) else useq
        return lost
    }
}
