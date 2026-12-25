package tech.playchess.replaychess.core.data.http

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.serializer
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import okhttp3.Interceptor
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.ForwardingSource
import okio.buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiAuth
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiFormat
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.api.apiDelete
import tech.playchess.replaychess.core.data.api.apiGet
import tech.playchess.replaychess.core.data.api.apiPost
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.application
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

@Serializable
private data class Thing(val name: String, val size: Int? = null)

@RunWith(RobolectricTestRunner::class)
class HttpApiClientTest {
    private val server = MockWebServer()
    private val auth = FakeAuth()
    private val signals = ApiSignals()
    private var online = true
    private lateinit var file: DataFile
    private lateinit var client: HttpApiClient

    private val get = apiGet<Thing>("/api/thing")

    @Before
    fun start() {
        server.start()
        file = DataFile(application)
        client = HttpApiClient(
            siteOrigin = server.url("/").toString().trimEnd('/'),
            clientHeader = "android/1.4.0 (7)",
            auth = auth,
            answers = AnswerStore(file),
            signals = signals,
            network = { online },
            io = Dispatchers.IO,
        )
    }

    @After
    fun stop() {
        server.close()
        file.close()
    }

    private fun answer(body: String, status: Int = 200, vararg headers: Pair<String, String>) = server.enqueue(
        MockResponse.Builder().code(status).body(body).apply { headers.forEach { (name, value) -> addHeader(name, value) } }.build(),
    )

    private fun ok(name: String, vararg headers: Pair<String, String>) = answer("""{"data":{"name":"$name","extra":[1]}}""", 200, *headers)

    private fun sent(): RecordedRequest = checkNotNull(server.takeRequest(2, TimeUnit.SECONDS)) { "Nothing was sent" }

    private fun nothingMoreSent() = assertNull(server.takeRequest(50, TimeUnit.MILLISECONDS))

    private fun errorOf(block: suspend () -> Unit) = runBlocking {
        try {
            block()
            throw AssertionError("It did not fail")
        } catch (e: ApiException) {
            e.error
        }
    }

    @Test
    fun `a request has the token and our headers, and nothing of a browser`() = runBlocking {
        answer("""{"data":{"name":"a"}}""", 200, "Set-Cookie" to "session=1; Path=/")
        ok("b")
        assertEquals("a", client.send(get.copy(query = listOf("q" to "a&b ü", "v" to "1"))).data.name)
        client.send(get)

        val first = sent()
        assertEquals("/api/thing?q=a%26b%20%C3%BC&v=1", first.target)
        assertEquals("Bearer token-of-${FakeAuth.ANNA}", first.headers["Authorization"])
        assertEquals("android/1.4.0 (7)", first.headers["x-rc-client"])
        assertEquals("application/json", first.headers["Accept"])
        assertEquals(36, first.headers["x-request-id"]?.length)
        listOf("Origin", "Referer", "Cookie", "Content-Type", "Idempotency-Key").forEach { assertNull(it, first.headers[it]) }
        val second = sent()
        assertNull("The server's cookie came back", second.headers["Cookie"])
        assertNotEquals(first.headers["x-request-id"], second.headers["x-request-id"])
    }

    @Test
    fun `a write sends its key and its body`() = runBlocking {
        ok("a", "Idempotent-Replayed" to "true")
        val answer = client.send(apiPost<Thing, Thing>("/api/thing", Thing("x"), idempotencyKey = "key-1"))
        assertTrue(answer.replayed)
        val request = sent()
        assertEquals("POST", request.method)
        assertEquals("key-1", request.headers["Idempotency-Key"])
        assertEquals("""{"name":"x"}""", request.body?.utf8())
        assertEquals("application/json; charset=utf-8", request.headers["Content-Type"])
    }

    @Test
    fun `a public route gets no token, an optional one only with a session`() = runBlocking {
        repeat(3) { ok("a") }
        client.send(get.copy(auth = ApiAuth.None))
        assertNull(sent().headers["Authorization"])
        client.send(get.copy(auth = ApiAuth.Optional))
        assertNotNull(sent().headers["Authorization"])
        auth.user.value = AuthUser.None
        client.send(get.copy(auth = ApiAuth.Optional))
        assertNull(sent().headers["Authorization"])
    }

    @Test
    fun `without a session nothing is sent`() {
        auth.user.value = AuthUser.None
        assertEquals(ApiErrorCode.UNAUTHORIZED, errorOf { client.send(get) }.code)
        nothingMoreSent()
    }

    @Test
    fun `work of another account is not sent`() {
        assertEquals(ApiErrorCode.UNAUTHORIZED, errorOf { client.send(get.copy(account = FakeAuth.BEN)) }.code)
        nothingMoreSent()
    }

    @Test
    fun `one fresh token after a 401, then no more`() = runBlocking {
        answer("""{"error":{"code":"unauthorized","message":"no"}}""", 401)
        ok("a")
        assertEquals("a", client.send(get).data.name)
        assertEquals("Bearer token-of-${FakeAuth.ANNA}", sent().headers["Authorization"])
        assertEquals("Bearer fresh", sent().headers["Authorization"])

        repeat(2) { answer("""{"error":{"code":"unauthorized","message":"no"}}""", 401) }
        val signal = async(Dispatchers.Unconfined) { signals.all.first() }
        assertEquals(401, errorOf { client.send(get) }.status)
        assertEquals(ApiSignal.SessionRefused("/api/thing"), signal.await())
        repeat(2) { sent() }
        nothingMoreSent()
    }

    @Test
    fun `an answer is kept with its ETag and shown again after a 304`() = runBlocking {
        ok("a", "ETag" to "\"1\"")
        client.send(get)
        assertNull(sent().headers["If-None-Match"])
        server.enqueue(MockResponse.Builder().code(304).build())
        val second = client.send(get)
        assertEquals("a", second.data.name)
        assertNotNull(second.savedAt)
        assertEquals("\"1\"", sent().headers["If-None-Match"])
        assertEquals("a", client.cached(get)?.data?.name)
        nothingMoreSent()
    }

    @Test
    fun `accounts never see each other's answers`() = runBlocking {
        ok("anna", "ETag" to "\"1\"")
        client.send(get)
        sent()
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        assertNull(client.cached(get))
        ok("ben", "ETag" to "\"1\"")
        assertEquals("ben", client.send(get).data.name)
        assertNull("The ETag of the other account was sent", sent().headers["If-None-Match"])
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        assertEquals("anna", client.cached(get)?.data?.name)
        client.clearCache()
        assertNull(client.cached(get))
    }

    @Test
    fun `an answer that was on its way during the sign-out is not kept`() = runBlocking {
        server.enqueue(MockResponse.Builder().body("""{"data":{"name":"a"}}""").addHeader("ETag", "\"1\"").headersDelay(300, TimeUnit.MILLISECONDS).build())
        val call = async(Dispatchers.IO) { client.send(get) }
        sent()
        client.clearCache()
        assertEquals("a", call.await().data.name)
        assertNull(client.cached(get))
    }

    @Test
    fun `what one person asked for is not repeated for the next one`() {
        answer("", 503)
        ok("b")
        val error = errorOf {
            coroutineScope {
                val call = async(Dispatchers.IO) { client.send(get) }
                sent()
                auth.user.value = AuthUser.Known(FakeAuth.BEN)
                call.await()
            }
        }
        assertEquals("unauthorized", error.code)
        nothingMoreSent()
    }

    @Test
    fun `an immutable answer is asked for once`() = runBlocking {
        val catalogue = get.copy(auth = ApiAuth.None, query = listOf("v" to "0a1b2c3d"))
        ok("a", "ETag" to "\"1\"", "Cache-Control" to "public, max-age=31536000, immutable")
        repeat(3) { assertEquals("a", client.send(catalogue).data.name) }
        sent()
        nothingMoreSent()
    }

    @Test
    fun `an answer of a write can be kept for the GET of the same thing, for its owner only`() = runBlocking {
        client.keep(get, Thing("made", 3))
        assertEquals(Thing("made", 3), client.cached(get)?.data)
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        assertNull(client.cached(get))
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        client.clearCache()
        assertNull(client.cached(get))
        nothingMoreSent()
    }

    @Test
    fun `without an ETag only what a screen asks for is kept`() = runBlocking {
        repeat(2) { ok("a") }
        client.send(get)
        assertNull(client.cached(get))
        client.send(get.copy(keep = true))
        assertEquals("a", client.cached(get)?.data?.name)
    }

    @Test
    fun `a read is repeated after a broken line and after 503, a write is not`() = runBlocking {
        server.enqueue(MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build())
        answer("""{"error":{"code":"unavailable","message":"later"}}""", 503, "Retry-After" to "0")
        ok("a")
        assertEquals("a", client.send(get).data.name)

        answer("""{"error":{"code":"unavailable","message":"later"}}""", 503)
        assertEquals(503, errorOf { client.send(apiPost<Thing, Thing>("/api/thing", Thing("x"))) }.status)
    }

    @Test
    fun `errors of every kind`() {
        answer(
            """{"error":{"code":"validation_failed","message":"no","fields":{"name":"short"},"details":{"reason":"x"},"requestId":"r1"}}""",
            400,
        )
        val validation = errorOf { client.send(get) }
        assertEquals(listOf("validation_failed", "short", "x", "r1"), validation.run { listOf(code, fields["name"], reason, requestId) })

        answer("""{"error":"Game not found"}""", 404)
        assertEquals("not_found" to "Game not found", errorOf { client.send(get) }.run { code to message })

        answer("<html>Bad gateway</html>", 418)
        assertEquals(418, errorOf { client.send(get) }.status)

        answer("""{"error":{"code":"rate_limited","message":"slow"}}""", 429, "Retry-After" to "40")
        assertEquals(40, errorOf { client.send(get) }.retryAfterSeconds)
    }

    @Test
    fun `an answer that cannot be read says where, without what was in it`() {
        answer("""{"data":{"name":{"first":"secret@example.com"}}}""", 200, "x-request-id" to "r2")
        val error = errorOf { client.send(get) }
        assertEquals(ApiErrorCode.CONTRACT_MISMATCH, error.code)
        assertTrue(error.message, error.message.startsWith("GET /api/thing: "))
        assertFalse(error.message, "secret" in error.message)
        assertEquals("r2", error.requestId)
    }

    @Test
    fun `no body, null and lists`() = runBlocking {
        server.enqueue(MockResponse.Builder().code(204).build())
        client.send(apiDelete<Unit>("/api/thing"))
        answer("""{"data":null}""")
        assertNull(client.send(apiGet<Thing?>("/api/thing")).data)
        answer("""{"data":[{"name":"a"}],"meta":{"nextCursor":"c1","total":12}}""")
        val list = client.send(apiGet<List<Thing>>("/api/things"))
        assertEquals(listOf(Thing("a")), list.data)
        assertEquals("c1" to 12, list.nextCursor to list.total)
        assertEquals(JsonPrimitive(12), (list.meta as JsonObject)["total"])
    }

    @Test
    fun `the token stays with our server when an answer leads elsewhere`() = runBlocking {
        val storage = MockWebServer()
        storage.start()
        storage.enqueue(MockResponse.Builder().body("1. e4").build())
        // Another host, not only another port: `localhost` against `127.0.0.1`.
        val elsewhere = storage.url("/file.pgn").newBuilder().host(if (storage.hostName == "localhost") "127.0.0.1" else "localhost").build()
        val text = ApiRequest(HttpMethod.GET, "/api/file", serializer<String>(), format = ApiFormat.Text)
        server.enqueue(MockResponse.Builder().code(302).addHeader("Location", "$elsewhere").build())
        assertEquals("1. e4", client.send(text).data)
        val there = checkNotNull(storage.takeRequest(2, TimeUnit.SECONDS))
        assertNull(there.headers["Authorization"])

        server.enqueue(MockResponse.Builder().code(302).addHeader("Location", "$elsewhere").build())
        assertEquals("$elsewhere", client.send(text.copy(format = ApiFormat.Address)).data)
        assertNull(storage.takeRequest(50, TimeUnit.MILLISECONDS))
        storage.close()
    }

    @Test
    fun `an upload has only the headers it was given`() = runBlocking {
        server.enqueue(MockResponse.Builder().code(200).build())
        client.upload("${server.url("/bucket/key")}", mapOf("Content-Type" to "image/webp", "x-amz-meta" to "1"), byteArrayOf(1, 2, 3))
        val request = sent()
        assertEquals("PUT" to "image/webp", request.method to request.headers["Content-Type"])
        assertEquals(3L, request.bodySize)
        assertNull(request.headers["Authorization"])
        assertNull(request.headers["x-rc-client"])
    }

    @Test
    fun `slow, dead and offline are different`() {
        server.enqueue(MockResponse.Builder().headersDelay(2, TimeUnit.SECONDS).build())
        val post = apiPost<Thing, Thing>("/api/thing", Thing("x"))
        assertEquals(ApiErrorCode.TIMEOUT, errorOf { client.send(post.copy(timeoutMillis = 100)) }.code)
        server.enqueue(MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build())
        server.enqueue(MockResponse.Builder().onRequestStart(SocketEffect.CloseSocket()).build())
        assertEquals(ApiErrorCode.NETWORK, errorOf { client.send(post) }.code)
        server.close()
        online = false
        assertEquals(ApiErrorCode.OFFLINE, errorOf { client.send(post) }.code)
        online = true
        assertEquals(ApiErrorCode.NETWORK, errorOf { client.send(post) }.code)
    }

    @Test
    fun `an event stream`() = runBlocking {
        server.enqueue(
            MockResponse.Builder().addHeader("Content-Type", "text/event-stream; charset=utf-8")
                .chunkedBody(": hello\n\nid: 1\nevent: meta\ndata: {\"a\":1}\n\nevent: done\ndata: {}\n\nevent: half\ndata: 1\n", 7).build(),
        )
        val events = client.stream(apiPost<Thing, Unit>("/api/coach", Thing("x"))).toList()
        assertEquals(listOf("meta" to "{\"a\":1}", "done" to "{}"), events.map { it.name to it.data })
        val request = sent()
        assertEquals("text/event-stream", request.headers["Accept"])
        assertEquals("identity", request.headers["Accept-Encoding"])
    }

    @Test
    fun `a stream that has ended is not closed on the thread of its reader`() {
        server.enqueue(
            MockResponse.Builder().addHeader("Content-Type", "text/event-stream").chunkedBody("data: 1\n\n".repeat(50), 9).build(),
        )
        val closedOn = CompletableFuture<Thread>()
        val watched = HttpApiClient(
            siteOrigin = server.url("/").toString().trimEnd('/'),
            clientHeader = "android/1.4.0 (7)",
            auth = auth,
            answers = AnswerStore(file),
            signals = signals,
            network = { online },
            io = Dispatchers.IO,
            interceptors = setOf(
                Interceptor { chain ->
                    val response = chain.proceed(chain.request())
                    val source = object : ForwardingSource(response.body.source()) {
                        override fun close() {
                            closedOn.complete(Thread.currentThread())
                            super.close()
                        }
                    }
                    response.newBuilder().body(source.buffer().asResponseBody(response.body.contentType())).build()
                },
            ),
        )
        // The main thread of the phone is this one: runBlocking keeps the reader on it.
        runBlocking { assertEquals("1", watched.stream(apiPost<Thing, Unit>("/api/coach", Thing("x"))).first().data) }
        assertNotEquals(Thread.currentThread(), closedOn.get(2, TimeUnit.SECONDS))
    }

    @Test
    fun `a refused stream fails before the first event, a collector that leaves cuts the line`() = runBlocking {
        answer("""{"error":{"code":"rate_limited","message":"slow"}}""", 429)
        assertEquals(429, errorOf { client.stream(apiPost<Thing, Unit>("/api/coach", Thing("x"))).toList() }.status)
        sent()

        server.enqueue(
            MockResponse.Builder().addHeader("Content-Type", "text/event-stream").chunkedBody("data: 1\n\n".repeat(50), 9)
                .throttleBody(9, 1, TimeUnit.SECONDS).build(),
        )
        val seen = mutableListOf<String>()
        val reader = launch(Dispatchers.IO) { client.stream(apiPost<Thing, Unit>("/api/coach", Thing("x"))).collect { seen += it.data } }
        while (seen.isEmpty()) delay(10)
        val before = System.nanoTime()
        reader.cancelAndJoin()
        assertTrue("The reader waited for the server", System.nanoTime() - before < 500_000_000)
    }

    @Test
    fun `many reads at once`() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                MockResponse.Builder().body("""{"data":{"name":"${request.target}"}}""").addHeader("ETag", "\"${request.target}\"").build()
        }
        val names = (1..40).map { i -> async { client.send(get.copy(path = "/api/thing/$i")).data.name } }.map { it.await() }
        assertEquals((1..40).map { "/api/thing/$it" }, names)
        assertEquals("/api/thing/7", client.cached(get.copy(path = "/api/thing/7"))?.data?.name)
    }
}
