package tech.playchess.replaychess.feature.play.support

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.newIdempotencyKey

/**
 * One Idempotency-Key for one thing the person wants: a second tap after a lost connection repeats the first request, so the
 * server never makes two games. The server keeps every final answer of a key for a day, a "no" too, and would repeat it after
 * the person has bought a membership or finished the other game. So any final answer ends the key, and so does another choice.
 */
internal class IntentKey(private val newKey: () -> String = ::newIdempotencyKey) {
    private var intent: Any? = null
    private var key = ""

    /** Runs [send] with the key for [wanted]. */
    suspend fun <T> use(wanted: Any, send: suspend (key: String) -> T): T = try {
        send(keyFor(wanted)).also { intent = null }
    } catch (failed: ApiException) {
        if (failed.error.isFinal) intent = null
        throw failed
    }

    private fun keyFor(wanted: Any): String {
        if (intent != wanted) {
            intent = wanted
            key = newKey()
        }
        return key
    }

    /** False: the server may have done the work all the same, or is still at it. */
    private val ApiError.isFinal: Boolean
        get() = !isConnectionProblem && code != ApiErrorCode.IN_FLIGHT && status in 400..499
}
