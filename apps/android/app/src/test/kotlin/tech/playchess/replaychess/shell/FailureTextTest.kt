package tech.playchess.replaychess.shell

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.shell.cover.FailureText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class FailureTextTest {
    private fun of(error: ApiError, attempts: Int = 1, isOffline: Boolean = false) = FailureText.of(error, "Your Account", attempts, isOffline)

    @Test
    fun `without a network the connection is to blame`() {
        val text = of(ApiError(ApiErrorCode.INTERNAL, status = 500), isOffline = true)
        assertEquals("Needs a Connection", text.title)
        assertEquals("Your Account loads when you’re back online.", text.message)
        assertTrue(text.isConnection)
        assertTrue(of(ApiError(ApiErrorCode.TIMEOUT)).isConnection)
    }

    @Test
    fun `too many requests wait as long as the server says`() {
        assertEquals(30, of(ApiError(ApiErrorCode.RATE_LIMITED, status = 429)).waitSeconds)
        val text = of(ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 90))
        assertEquals("Slow Down a Little", text.title)
        assertEquals(90, text.waitSeconds)
    }

    @Test
    fun `a second failure does not promise that trying again helps`() {
        val error = ApiError(ApiErrorCode.INTERNAL, status = 500)
        assertEquals("Trying again usually fixes it.", of(error).message)
        assertEquals("Still not working. Try again in a minute.", of(error, attempts = 2).message)
        assertNull(of(error).waitSeconds)
    }
}
