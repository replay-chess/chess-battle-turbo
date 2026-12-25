package tech.playchess.replaychess.core.data.api

import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.serializer
import tech.playchess.replaychess.core.data.model.RcJson
import java.util.UUID

/**
 * The HTTP API of the web app (`01`). Every call throws [ApiException] and nothing else, so a caller has one thing to
 * catch. The client adds the session token, `x-rc-client`, a request id, ETags and the retries the API allows.
 */
interface ApiClient {
    suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T>

    /** An event stream, such as the coach. Cancelling the collector closes the connection. */
    fun stream(request: ApiRequest<*>): Flow<ServerEvent>

    /**
     * The last answer the phone kept for this account, or null. Never asks the network, so a screen can show it at once and
     * then [send]. Kept are answers with an ETag and requests with [ApiRequest.keep]; [ApiResponse.savedAt] is their age.
     */
    suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = null

    /**
     * Keeps [value] as the last answer of the GET [request], as if the server had just sent it: a session that a POST made can
     * then be opened again without a network.
     */
    suspend fun <T> keep(request: ApiRequest<T>, value: T) = Unit

    /**
     * Sends a file to storage outside our API (`AvatarUpload`): with the given headers only, never with our token.
     */
    suspend fun upload(url: String, headers: Map<String, String>, bytes: ByteArray): Unit =
        throw ApiException(ApiError(ApiErrorCode.NOT_CONFIGURED))

    /** Removes every cached answer. Sign-out and every change of account need this (`01` section 5.4). */
    suspend fun clearCache()
}

enum class HttpMethod { GET, POST, PUT, PATCH, DELETE }

enum class ApiAuth {
    /** Public route: send no token. */
    None,

    /** Send the token when there is a session. */
    Optional,

    /** Needs a session: without one the call fails with [ApiErrorCode.UNAUTHORIZED] and sends nothing. */
    Required,
}

/** One call. Make it with [apiGet], [apiPost], [apiPut], [apiPatch] or [apiDelete]. */
data class ApiRequest<T>(
    val method: HttpMethod,
    /** Starts with `/api/`. Put values from outside through `WebAddress.of`, so they are escaped. */
    val path: String,
    val response: KSerializer<T>,
    val query: List<Pair<String, String>> = emptyList(),
    val body: JsonElement? = null,
    val auth: ApiAuth = ApiAuth.Required,
    /**
     * A UUID v4 for routes that need one (`01` section 5.3). Make one per press with [newIdempotencyKey], keep it while the
     * network fails, and drop it after any answer.
     */
    val idempotencyKey: String? = null,
    val timeoutMillis: Long = DEFAULT_TIMEOUT_MILLIS,
    /** Keep the answer on the phone for [ApiClient.cached], also when the server sends no ETag. */
    val keep: Boolean = false,
    val format: ApiFormat = ApiFormat.Json,
    /** Work that was saved for one account (its Clerk id): with another one signed in the call fails and sends nothing. */
    val account: String? = null,
) {
    companion object {
        const val DEFAULT_TIMEOUT_MILLIS = 15_000L
    }
}

enum class ApiFormat {
    Json,

    /** The answer is a text file, such as a PGN: `ApiRequest<String>`. */
    Text,

    /**
     * The answer sends us to a file somewhere else: `ApiRequest<String>` gives that address. It works for a few minutes and
     * without our token, so it can be opened in the browser. The client does not follow it.
     */
    Address,
}

data class ApiResponse<T>(
    val data: T,
    val status: Int = 200,
    /** Next page of a list, or null on the last page. */
    val nextCursor: String? = null,
    val total: Int? = null,
    /** The whole `meta` object of a list, for its extra fields. */
    val meta: JsonObject? = null,
    /** The server answered this idempotency key before. */
    val replayed: Boolean = false,
    /** Epoch milliseconds of the phone, when the answer comes from its memory: from [ApiClient.cached] or a 304. */
    val savedAt: Long? = null,
)

/** The extra fields of a list, such as `answer.metaAs<GamesMeta>()`. Null when there is no `meta`. */
inline fun <reified M> ApiResponse<*>.metaAs(): M? =
    meta?.let { runCatching { RcJson.decodeFromJsonElement(serializer<M>(), it) }.getOrNull() }

/** One frame of an event stream. */
data class ServerEvent(val name: String, val data: String, val id: String? = null)

fun newIdempotencyKey(): String = UUID.randomUUID().toString()

inline fun <reified T> apiGet(
    path: String,
    query: List<Pair<String, String>> = emptyList(),
    auth: ApiAuth = ApiAuth.Required,
): ApiRequest<T> = ApiRequest(HttpMethod.GET, path, serializer<T>(), query = query, auth = auth)

inline fun <reified B, reified T> apiPost(
    path: String,
    body: B,
    idempotencyKey: String? = null,
    auth: ApiAuth = ApiAuth.Required,
): ApiRequest<T> = ApiRequest(
    HttpMethod.POST,
    path,
    serializer<T>(),
    body = RcJson.encodeToJsonElement(serializer<B>(), body),
    auth = auth,
    idempotencyKey = idempotencyKey,
)

inline fun <reified B, reified T> apiPut(path: String, body: B, auth: ApiAuth = ApiAuth.Required): ApiRequest<T> =
    ApiRequest(HttpMethod.PUT, path, serializer<T>(), body = RcJson.encodeToJsonElement(serializer<B>(), body), auth = auth)

inline fun <reified B, reified T> apiPatch(path: String, body: B, auth: ApiAuth = ApiAuth.Required): ApiRequest<T> =
    ApiRequest(HttpMethod.PATCH, path, serializer<T>(), body = RcJson.encodeToJsonElement(serializer<B>(), body), auth = auth)

/** For an answer without a body (204) use `apiDelete<Unit>`. */
inline fun <reified T> apiDelete(path: String, auth: ApiAuth = ApiAuth.Required): ApiRequest<T> =
    ApiRequest(HttpMethod.DELETE, path, serializer<T>(), auth = auth)
