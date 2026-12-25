package tech.playchess.replaychess.core.data.http

import okhttp3.Interceptor
import okhttp3.Response
import tech.playchess.replaychess.core.data.service.ServerClock

/** The first guess of the server's time, from the `Date` of an answer. The socket measures it better later. */
internal class ClockSeed(private val clock: () -> ServerClock) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        // An answer to one person cannot come from a cache on the way, which would keep an old date.
        val date = response.headers.getDate("Date")
        if (date != null && chain.request().header("Authorization") != null) {
            val clock = clock()
            // The server dates an answer when the work is done, so what counts is the arrival, not half of the whole wait.
            val now = clock.deviceMillis()
            // The header has whole seconds: in the middle of one is the best guess.
            clock.seed(now, now, date.time + HALF_A_SECOND)
        }
        return response
    }

    private companion object {
        const val HALF_A_SECOND = 500
    }
}
