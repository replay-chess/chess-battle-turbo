package tech.playchess.replaychess.core.data.http

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import tech.playchess.replaychess.core.data.api.ApiAuth
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiFormat
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.SavedAnswer
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resumeWithException

/** Tells whether the phone has a network at all. */
internal fun interface NetworkState {
    fun isOnline(): Boolean
}

/** An open event stream. [close] it when it is not needed any more. */
internal interface OpenStream : AutoCloseable {
    /** Ends when the server closes the stream. */
    val events: Flow<ServerEvent>
}

internal interface StreamSource {
    /** Waits for the headers. A refusal is an [ApiException], before the first event. */
    suspend fun open(request: ApiRequest<*>): OpenStream
}

/**
 * The API over OkHttp (`01`). No cookies, no cache of OkHttp and no `Origin`: the server answers a phone by its token alone.
 *
 * What it keeps on the phone belongs to one account, because two ETags of the API do not name the account they are for.
 */
internal class HttpApiClient(
    siteOrigin: String,
    private val clientHeader: String,
    private val auth: AuthProvider,
    private val answers: AnswerStore,
    private val signals: ApiSignals,
    private val network: NetworkState,
    private val io: CoroutineDispatcher,
    interceptors: Set<Interceptor> = emptySet(),
    private val now: () -> Long = System::currentTimeMillis,
) : ApiClient, StreamSource {
    private val site = siteOrigin.toHttpUrl()

    /** Grows with every [clearCache], so an answer that was on its way is not kept afterwards. */
    private val cacheAge = AtomicInteger()

    /** Between the look at [cacheAge] and the writing nobody may empty the store. */
    private val keeping = Any()

    private val http = OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .cache(null)
        .dispatcher(Dispatcher().apply { maxRequestsPerHost = 16 })
        .followRedirects(true)
        .followSslRedirects(false)
        .retryOnConnectionFailure(true)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(0, TimeUnit.SECONDS)
        .apply { interceptors.forEach(::addInterceptor) }
        .build()

    /** For answers that are only an address: OkHttp would go there. */
    private val httpWithoutRedirects = http.newBuilder().followRedirects(false).build()

    /** The server sends a comment every 15 s: after 25 s of silence the line is dead. */
    private val httpForStreams = http.newBuilder().readTimeout(STREAM_SILENCE_SECONDS, TimeUnit.SECONDS).build()

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> = withContext(io) {
        attempt(pinned(request), failures = 0)
    }

    /** What one person asks for never goes out with the token of the next one, however long it waited or was tried again. */
    private fun <T> pinned(request: ApiRequest<T>): ApiRequest<T> =
        if (request.auth == ApiAuth.None || request.account != null) request else request.copy(account = auth.user.value.accountId)

    private tailrec suspend fun <T> attempt(request: ApiRequest<T>, failures: Int): ApiResponse<T> {
        val error = try {
            return once(request)
        } catch (e: ApiException) {
            e
        }
        val failed = failures + 1
        if (request.method != HttpMethod.GET || !RetryPolicy.retries(error.error, failed)) {
            signals.report(request.path, error.error)
            throw error
        }
        delay(RetryPolicy.delayMillis(error.error, failed))
        return attempt(request, failed)
    }

    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = withContext(io) {
        val owner = ownerOf(request) ?: return@withContext null
        val saved = answers.read(owner, addressOf(request)) ?: return@withContext null
        // Written by an older version of the app, perhaps with another shape.
        runCatching { decode(request, 200, saved.body, false).copy(savedAt = saved.savedAt) }.getOrNull()
    }

    override suspend fun <T> keep(request: ApiRequest<T>, value: T) = withContext(io) {
        val age = cacheAge.get()
        val owner = ownerOf(request) ?: return@withContext
        val body = buildJsonObject { put("data", RcJson.encodeToJsonElement(request.response, value)) }.toString()
        synchronized(keeping) {
            if (owner == ownerOf(request) && cacheAge.get() == age) {
                answers.write(owner, addressOf(request), SavedAnswer(null, body, now(), fixed = false))
            }
        }
    }

    override suspend fun clearCache() = withContext(io) {
        synchronized(keeping) {
            cacheAge.incrementAndGet()
            answers.clear()
        }
    }

    override suspend fun upload(url: String, headers: Map<String, String>, bytes: ByteArray) = withContext(io) {
        val address = url.toHttpUrlOrNull() ?: throw ApiException(ApiError(ApiErrorCode.CONTRACT_MISMATCH, "Not an address"))
        val type = headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value
        val request = Request.Builder().url(address).put(bytes.toRequestBody(type?.toMediaType()))
        headers.filterKeys { !it.equals("Content-Type", ignoreCase = true) }.forEach(request::header)
        val answer = http.newCall(request.build()).read(UPLOAD_TIMEOUT_MILLIS)
        if (answer.status !in 200..299) throw ApiException(ApiError(ApiErrorCode.UPSTREAM_UNAVAILABLE, status = answer.status))
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = flow {
        open(request).use { stream -> stream.events.collect { emit(it) } }
    }

    /** Without `withContext`: a cancelled one would drop an open stream without closing it. */
    override suspend fun open(request: ApiRequest<*>): OpenStream = try {
        pinned(request).let { openWith(it, refreshed = false) ?: requireNotNull(openWith(it, refreshed = true)) }
    } catch (e: ApiException) {
        signals.report(request.path, e.error)
        throw e
    }

    /** Null: refused for the token, and a fresh one may help. */
    private suspend fun openWith(request: ApiRequest<*>, refreshed: Boolean): OpenStream? {
        val wire = wire(request, tokenFor(request, refreshed))
            .header("Accept", EVENT_STREAM)
            // Compression holds sentences back until a block is full.
            .header("Accept-Encoding", "identity")
        val call = httpForStreams.newCall(wire.build())
        val response = call.await { response ->
            when {
                response.code == 200 && response.header("Content-Type")?.startsWith(EVENT_STREAM) == true -> response
                response.code == 401 && request.auth != ApiAuth.None && !refreshed -> null.also { response.close() }
                else -> response.use {
                    throw ApiException(
                        if (it.isSuccessful) {
                            mismatch(it.code, "Not an event stream", it.header(REQUEST_ID))
                        } else {
                            ErrorParser.parse(it.code, it.body.string(), it.header(REQUEST_ID), it.header("Retry-After"))
                        },
                    )
                }
            }
        }
        return response?.let { HttpStream(call, it) }
    }

    private inner class HttpStream(private val call: Call, private val response: Response) : OpenStream {
        /** Reading blocks a thread, so when the collector goes away the connection is cut to free it. */
        override val events: Flow<ServerEvent> = callbackFlow {
            launch(io) {
                val reader = ServerEventReader(response.body.source())
                try {
                    while (true) send(reader.next() ?: break)
                    channel.close()
                } catch (e: IOException) {
                    channel.close(ApiException(connectionError(e), e))
                }
            }
            awaitClose { call.cancel() }
        }

        override fun close() {
            call.cancel()
            closeAway(response)
        }
    }

    /** Closing reads what is left of the body, and whoever closes may be on the main thread, where Android forbids that. */
    private fun closeAway(response: Response) = io.asExecutor().execute { response.close() }

    /** One call, with one fresh token after a 401 and without the ETag when its answer is gone. */
    private suspend fun <T> once(request: ApiRequest<T>): ApiResponse<T> {
        val owner = ownerOf(request)
        val address = addressOf(request)
        val age = cacheAge.get()
        val saved = if (request.method == HttpMethod.GET && request.format == ApiFormat.Json && owner != null) {
            answers.read(owner, address)
        } else {
            null
        }
        if (saved != null && saved.fixed) return decode(request, 200, saved.body, false).copy(savedAt = saved.savedAt)

        var answer = call(request, saved?.etag, refreshed = false)
        if (answer.status == 401 && request.auth != ApiAuth.None) answer = call(request, saved?.etag, refreshed = true)
        if (answer.status == 304) {
            val body = saved?.body
            if (body != null && cacheAge.get() == age) {
                val savedAt = now()
                answers.touch(requireNotNull(owner), address, savedAt)
                return decode(request, 200, body, false).copy(savedAt = savedAt)
            }
            answer = call(request, null, refreshed = false)
        }
        if (request.format == ApiFormat.Address && answer.status in 300..399) {
            val target = answer.location ?: throw ApiException(mismatch(answer.status, "No address", answer.requestId))
            @Suppress("UNCHECKED_CAST")
            return ApiResponse(target as T, answer.status)
        }
        if (answer.status !in 200..299) {
            throw ApiException(ErrorParser.parse(answer.status, answer.body, answer.requestId, answer.retryAfter))
        }
        val response = try {
            decode(request, answer.status, answer.body, answer.replayed)
        } catch (e: IllegalArgumentException) {
            // The text of the exception quotes the answer, which can hold names and mail addresses: keep only its first line.
            val reason = e.message.orEmpty().lineSequence().first().take(200)
            throw ApiException(mismatch(answer.status, "${request.method} ${request.path}: $reason", answer.requestId))
        }
        val keep = request.method == HttpMethod.GET && request.format == ApiFormat.Json && (request.keep || answer.etag != null)
        if (keep && owner != null) synchronized(keeping) {
            if (owner == ownerOf(request) && cacheAge.get() == age) {
                answers.write(owner, address, SavedAnswer(answer.etag, answer.body, now(), fixed = answer.immutable))
            }
        }
        return response
    }

    private suspend fun call(request: ApiRequest<*>, etag: String?, refreshed: Boolean): Answer {
        val wire = wire(request, tokenFor(request, refreshed)).header("Accept", ACCEPT.getValue(request.format))
        if (etag != null) wire.header("If-None-Match", etag)
        val client = if (request.format == ApiFormat.Address) httpWithoutRedirects else http
        return client.newCall(wire.build()).read(request.timeoutMillis)
    }

    private suspend fun tokenFor(request: ApiRequest<*>, refreshed: Boolean): String? {
        if (request.auth == ApiAuth.None) return null
        val token = auth.token(forceRefresh = refreshed)
        val stranger = request.account != null && request.account != auth.user.value.accountId
        if ((token == null && request.auth == ApiAuth.Required) || stranger) {
            throw ApiException(ApiError(ApiErrorCode.UNAUTHORIZED, "No session"))
        }
        return token
    }

    private fun wire(request: ApiRequest<*>, token: String?): Request.Builder {
        val body = request.body?.toString()?.toRequestBody(JSON)
        val builder = Request.Builder()
            .url(site.toString().trimEnd('/') + addressOf(request))
            .header("x-rc-client", clientHeader)
            .header(REQUEST_ID, UUID.randomUUID().toString())
        when (request.method) {
            HttpMethod.GET -> builder.get()
            HttpMethod.DELETE -> if (body == null) builder.delete() else builder.delete(body)
            else -> builder.method(request.method.name, body ?: ByteArray(0).toRequestBody())
        }
        request.idempotencyKey?.let { builder.header("Idempotency-Key", it) }
        token?.let { builder.header("Authorization", "Bearer $it") }
        return builder
    }

    /** [JsonObject] with `data` and, for lists, `meta`. */
    @OptIn(ExperimentalSerializationApi::class)
    private fun <T> decode(request: ApiRequest<T>, status: Int, body: String, replayed: Boolean): ApiResponse<T> {
        @Suppress("UNCHECKED_CAST")
        fun plain(value: Any?) = ApiResponse(value as T, status, replayed = replayed)
        if (request.format == ApiFormat.Text) return plain(body)
        if (request.response.descriptor == Unit.serializer().descriptor) return plain(Unit)
        if (body.isEmpty()) {
            if (request.response.descriptor.isNullable) return plain(null)
            throw SerializationException("The answer is empty")
        }
        val root = RcJson.parseToJsonElement(body) as? JsonObject ?: throw SerializationException("The answer is no object")
        val data = root["data"] ?: throw SerializationException("The answer has no data")
        val meta = root["meta"] as? JsonObject
        return ApiResponse(
            data = if (data is JsonNull && request.response.descriptor.isNullable) {
                @Suppress("UNCHECKED_CAST")
                (null as T)
            } else {
                RcJson.decodeFromJsonElement(request.response, data)
            },
            status = status,
            nextCursor = (meta?.get("nextCursor") as? JsonPrimitive)?.contentOrNull,
            total = (meta?.get("total") as? JsonPrimitive)?.intOrNull,
            meta = meta,
            replayed = replayed,
        )
    }

    /** Null: nobody the answer could be kept for. */
    private fun ownerOf(request: ApiRequest<*>): String? =
        if (request.auth == ApiAuth.None) AnswerStore.PUBLIC else auth.user.value.accountId

    private fun addressOf(request: ApiRequest<*>): String {
        if (request.query.isEmpty()) return request.path
        val query = "http://q/".toHttpUrl().newBuilder().apply { request.query.forEach { (k, v) -> addQueryParameter(k, v) } }
        return request.path + "?" + query.build().encodedQuery
    }

    private fun connectionError(e: IOException): ApiError = when {
        e is InterruptedIOException -> ApiError(ApiErrorCode.TIMEOUT)
        (e is UnknownHostException || e is ConnectException || e is NoRouteToHostException) && !network.isOnline() ->
            ApiError(ApiErrorCode.OFFLINE)
        else -> ApiError(ApiErrorCode.NETWORK)
    }

    private fun mismatch(status: Int, message: String, requestId: String?) =
        ApiError(ApiErrorCode.CONTRACT_MISMATCH, message, status, requestId = requestId)

    /** Everything of a response that the rest needs, read to the end. */
    private class Answer(
        val status: Int,
        val body: String,
        val etag: String?,
        val immutable: Boolean,
        val requestId: String?,
        val retryAfter: String?,
        val replayed: Boolean,
        val location: String?,
    )

    private suspend fun Call.read(timeoutMillis: Long): Answer {
        timeout().timeout(timeoutMillis, TimeUnit.MILLISECONDS)
        return await { response ->
            response.use {
                Answer(
                    status = it.code,
                    body = it.body.string(),
                    etag = it.header("ETag"),
                    immutable = it.header("Cache-Control")?.contains("immutable") == true,
                    requestId = it.header(REQUEST_ID),
                    retryAfter = it.header("Retry-After"),
                    replayed = it.header("Idempotent-Replayed") == "true",
                    location = it.header("Location")?.let { target -> it.request.url.resolve(target)?.toString() },
                )
            }
        }
    }

    /** Runs the call. [read] is on the thread of the call, so that a cancelled coroutine also stops a slow body. */
    private suspend fun <R> Call.await(read: (Response) -> R): R = suspendCancellableCoroutine { waiting ->
        waiting.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = waiting.resumeWithException(ApiException(connectionError(e), e))

            override fun onResponse(call: Call, response: Response) {
                val result = try {
                    read(response)
                } catch (e: IOException) {
                    return onFailure(call, e)
                } catch (e: ApiException) {
                    return waiting.resumeWithException(e)
                }
                waiting.resume(result) { _, late, _ -> (late as? Response)?.let(::closeAway) }
            }
        })
    }

    private companion object {
        const val REQUEST_ID = "x-request-id"
        const val EVENT_STREAM = "text/event-stream"
        const val STREAM_SILENCE_SECONDS = 25L
        const val UPLOAD_TIMEOUT_MILLIS = 60_000L
        val JSON = "application/json".toMediaType()
        val ACCEPT = mapOf(ApiFormat.Json to "application/json", ApiFormat.Text to "*/*", ApiFormat.Address to "*/*")
    }
}
