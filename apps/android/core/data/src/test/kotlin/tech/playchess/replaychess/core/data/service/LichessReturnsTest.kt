package tech.playchess.replaychess.core.data.service

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LichessReturnsTest {
    private val returns = LichessReturns("https://dev.example")

    @Test
    fun `the web link and the app link carry the same answer`() {
        for (base in listOf("https://dev.example/native/lichess", "tech.playchess.app:/lichess")) {
            assertTrue(returns.offer("$base?code=liu_AbC-123&state=xyz%7E1"))
            assertEquals(LichessReturn("liu_AbC-123", "xyz~1", null), returns.pending.value)
            returns.consume()
            assertNull(returns.pending.value)
        }
    }

    @Test
    fun `a refusal is an answer too`() {
        assertTrue(returns.offer("tech.playchess.app:/lichess?state=s1&error=access_denied"))
        assertEquals(LichessReturn(null, "s1", "access_denied"), returns.pending.value)
    }

    @Test
    fun `other links and other sites are not taken`() {
        val links = listOf(
            "https://dev.example/train",
            "https://evil.example/native/lichess?code=1",
            "https://dev.example/native/lichess/x?code=1",
            "/lichess?code=1",
        )
        for (link in links) assertFalse(returns.offer(link), link)
        assertNull(returns.pending.value)
    }
}
