package tech.playchess.replaychess.core.data.http

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import kotlin.math.pow
import kotlin.random.Random

/** When a read is tried again (`01` section 9). Writes never are: what must arrive goes through the `Outbox`. */
internal object RetryPolicy {
    /** [failures]: how often the call has failed, 1 or more. */
    fun retries(error: ApiError, failures: Int): Boolean = when (error.code) {
        ApiErrorCode.NETWORK, ApiErrorCode.TIMEOUT, ApiErrorCode.INTERNAL, ApiErrorCode.UNAVAILABLE -> failures <= 2
        ApiErrorCode.UPSTREAM_UNAVAILABLE -> failures <= 1
        else -> false
    } && error.status !in 400..499

    fun delayMillis(error: ApiError, failures: Int, random: Random = Random): Long {
        error.retryAfterSeconds?.let { return (it * 1_000L).coerceAtMost(LONGEST_WAIT_MILLIS) }
        val base = (1_000 * 3.0.pow(failures - 1)).coerceAtMost(8_000.0)
        return (base * random.nextDouble(0.75, 1.25)).toLong()
    }

    /** A person waits for the screen: longer than this, the error is the better answer. */
    private const val LONGEST_WAIT_MILLIS = 10_000L
}
