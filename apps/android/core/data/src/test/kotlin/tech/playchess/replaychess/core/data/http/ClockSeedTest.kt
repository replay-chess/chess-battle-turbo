package tech.playchess.replaychess.core.data.http

import kotlinx.coroutines.flow.MutableStateFlow
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Test
import tech.playchess.replaychess.core.data.service.ServerClock
import java.util.concurrent.TimeUnit

class ClockSeedTest {
    private var now = 1_000_000L
    private val seeds = mutableListOf<List<Long>>()
    private val clock = object : ServerClock {
        override val offsetMillis = MutableStateFlow(0L)

        override fun nowMillis() = now

        override fun deviceMillis() = now

        override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) {
            seeds += listOf(sentAt, receivedAt, serverNow)
        }

        override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    }

    @Test
    fun `a slow answer counts from its arrival, an answer for everybody does not count`() = MockWebServer().use { server ->
        server.start()
        val http = OkHttpClient.Builder().addInterceptor(ClockSeed { clock })
            // The work of the server takes six seconds.
            .addInterceptor { chain -> chain.proceed(chain.request()).also { now += 6_000 } }.build()
        repeat(2) {
            server.enqueue(MockResponse.Builder().addHeader("Date", "Thu, 24 Dec 2026 18:30:00 GMT").headersDelay(1, TimeUnit.MILLISECONDS).build())
        }
        val request = Request.Builder().url(server.url("/api/me"))
        http.newCall(request.build()).execute().close()
        assertEquals(emptyList<List<Long>>(), seeds)
        http.newCall(request.header("Authorization", "Bearer x").build()).execute().close()
        assertEquals(listOf(listOf(1_012_000L, 1_012_000L, 1_798_137_000_500L)), seeds)
    }
}
