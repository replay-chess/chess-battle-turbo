package tech.playchess.replaychess.feature.play

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlinx.coroutines.test.runTest
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.feature.play.support.IntentKey

class IntentKeyTest {
    private var made = 0
    private val keys = IntentKey { "key-${++made}" }

    private suspend fun fails(wanted: String, error: ApiError): String {
        var used = ""
        assertFailsWith<ApiException> {
            keys.use(wanted) { key ->
                used = key
                throw ApiException(error)
            }
        }
        return used
    }

    @Test
    fun `without a final answer the same wish keeps its key`() = runTest {
        val first = fails("bot", ApiError(ApiErrorCode.NETWORK))
        assertEquals(first, fails("bot", ApiError(ApiErrorCode.TIMEOUT)))
        assertEquals(first, fails("bot", ApiError(ApiErrorCode.INTERNAL, status = 502)))
        assertEquals(first, fails("bot", ApiError(ApiErrorCode.IN_FLIGHT, status = 409)))
        assertEquals(first, keys.use("bot") { it })
        assertNotEquals(first, keys.use("bot") { it })
    }

    @Test
    fun `a no ends the key, for the server would repeat it`() = runTest {
        val refused = fails("bot", ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402))
        assertNotEquals(refused, keys.use("bot") { it })
        val busy = fails("bot", ApiError(ApiErrorCode.CONFLICT, status = 409))
        assertNotEquals(busy, keys.use("bot") { it })
    }

    @Test
    fun `another wish has another key`() = runTest {
        val first = fails("white", ApiError(ApiErrorCode.NETWORK))
        assertNotEquals(first, fails("black", ApiError(ApiErrorCode.NETWORK)))
    }
}
