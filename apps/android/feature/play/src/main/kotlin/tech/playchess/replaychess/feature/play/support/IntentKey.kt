package tech.playchess.replaychess.feature.play.support

import tech.playchess.replaychess.core.data.api.newIdempotencyKey

/**
 * One Idempotency-Key for one thing the person wants: a second tap after a lost connection repeats the first request, so the
 * server never makes two games. Another choice, or a success, starts a new one.
 */
internal class IntentKey(private val newKey: () -> String = ::newIdempotencyKey) {
    private var intent: Any? = null
    private var key = ""

    fun keyFor(wanted: Any): String {
        if (intent != wanted) {
            intent = wanted
            key = newKey()
        }
        return key
    }

    fun finish() {
        intent = null
    }
}
