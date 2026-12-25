package tech.playchess.replaychess.core.data.fixture

import android.util.Log
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import tech.playchess.replaychess.core.data.model.RcJson
import java.io.IOException
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Answers the API from the files of a scenario. Nothing reaches a network, whatever the address is. */
internal class FixtureServer(
    private val scenario: FixtureFiles.Scenario,
    private val log: (String) -> Unit = { Log.w("ReplayChess", it) },
    private val sleep: (Long) -> Unit = Thread::sleep,
) : Interceptor {
    /** From then on every call fails as it does without a network. */
    @Volatile
    var isOffline = false

    private val used = ConcurrentHashMap<FixtureFiles.Route, AtomicInteger>()

    override fun intercept(chain: Interceptor.Chain): Response {
        if (isOffline) throw UnknownHostException("The scenario is offline")
        val request = chain.request()
        val body = request.jsonBody()
        val address = request.url
        val path = address.pathSegments.filter(String::isNotEmpty)
        val query = address.queryParameterNames.associateWith { address.queryParameter(it).orEmpty() }
        for (index in scenario.chain) {
            val route = index.routes.firstOrNull { it.matches(request.method.uppercase(), path, query, body) } ?: continue
            val turn = used.getOrPut(route) { AtomicInteger() }.getAndIncrement()
            val file = if (turn == 0 || route.then.isEmpty()) route.file else route.then[(turn - 1).coerceAtMost(route.then.lastIndex)]
            val json = scenario.json(index.scenario, file) ?: throw IOException("No file ${index.scenario}/$file")
            val answer = RcJson.decodeFromJsonElement<FixtureFiles.Answer>(json)
            if (route.kind == "sse") return stream(request, answer)
            return plain(request, answer.copy(body = route.echo.fold(answer.body) { own, echo -> echo.apply(own, body) }))
        }
        log("No fixture: ${request.method} ${address.encodedPath}${address.encodedQuery?.let { "?$it" }.orEmpty()}")
        return response(request, FixtureFiles.Answer(404), NOT_FOUND.toResponseBody(JSON))
    }

    private fun plain(request: Request, answer: FixtureFiles.Answer): Response {
        val type = answer.headers.entries.firstOrNull { it.key.equals("content-type", ignoreCase = true) }?.value
        return response(request, answer, answer.text.toResponseBody(type?.toMediaTypeOrNull() ?: JSON))
    }

    private fun stream(request: Request, answer: FixtureFiles.Answer): Response {
        val source = FrameSource(answer).buffer()
        return response(
            request,
            answer,
            object : ResponseBody() {
                override fun contentType(): MediaType? = "text/event-stream".toMediaTypeOrNull()

                override fun contentLength(): Long = -1

                override fun source(): BufferedSource = source
            },
        )
    }

    private fun response(request: Request, answer: FixtureFiles.Answer, body: ResponseBody) = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(answer.status)
        .message("")
        .apply { answer.headers.forEach { (name, value) -> header(name, value) } }
        .body(body)
        .build()

    /** Gives one frame after the other, each after its pause. */
    private inner class FrameSource(private val answer: FixtureFiles.Answer) : Source {
        private var next = 0

        @Volatile
        private var closed = false

        override fun read(sink: Buffer, byteCount: Long): Long {
            val frame = answer.events.getOrNull(next) ?: if (answer.end == "cut") throw IOException("The line is dead") else return -1
            next++
            sleep(frame.afterMs)
            if (closed) throw IOException("Closed")
            val text = frame.text.encodeToByteArray()
            sink.write(text)
            return text.size.toLong()
        }

        override fun timeout(): Timeout = Timeout.NONE

        override fun close() {
            closed = true
        }
    }

    private fun Request.jsonBody(): JsonObject? {
        val bytes = Buffer().also { body?.writeTo(it) }
        return runCatching { RcJson.parseToJsonElement(bytes.readUtf8()) as? JsonObject }.getOrNull()
    }

    private companion object {
        val JSON = "application/json".toMediaTypeOrNull()
        const val NOT_FOUND = """{"error":{"code":"not_found","message":"Not found.","requestId":"fixture"}}"""
    }
}
