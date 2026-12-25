package tech.playchess.replaychess.feature.train

import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import java.io.File
import java.time.Instant

internal const val DAILY = "cm76xmk8132a3dt002xld38bs"
internal const val PUZZLES = "cmutfp8kr93yec2zr277uvbqb"

internal fun failure(code: String, details: JsonObject? = null, retryAfter: Int? = null, status: Int = 400) =
    ApiException(ApiError(code, status = status, details = details, retryAfterSeconds = retryAfter))

internal val noNetwork get() = ApiException(ApiError(ApiErrorCode.NETWORK))

internal fun reason(text: String) = buildJsonObject { put("reason", JsonPrimitive(text)) }

/** The recorded answers of `packages/native-fixtures`, and what the phone keeps. */
internal class RecordedApi(private val scenario: String = "member-default") : ApiClient {
    private val folder = File(checkNotNull(System.getProperty("rc.repo")) { "run the tests with Gradle" }, "packages/native-fixtures/scenarios")
    private val files = HashMap<String, JsonObject>()

    private fun json(path: String) = files.getOrPut(path) { RcJson.parseToJsonElement(File(folder, path).readText()).jsonObject }

    val sent = mutableListOf<ApiRequest<*>>()
    val kept = HashMap<String, Any?>()

    /** Before the files are asked: throws, or changes the data. Null: the file. */
    var answer: (ApiRequest<*>) -> JsonElement? = { null }

    fun sentTo(path: String) = sent.filter { it.path == path }

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        answer(request)?.let { return ApiResponse(read(request, it)) }
        val body = recorded(request)
        val meta = body["meta"] as? JsonObject
        return ApiResponse(
            read(request, body["data"] ?: JsonNull),
            nextCursor = (meta?.get("nextCursor") as? JsonPrimitive)?.contentOrNull,
            meta = meta,
        )
    }

    private fun recorded(request: ApiRequest<*>): JsonObject {
        val path = request.path.trim('/').split('/')
        val query = request.query.toMap()
        var name: String? = scenario
        while (name != null) {
            val index = json("$name/index.json")
            val route = index["routes"]?.jsonArray?.map { it.jsonObject }?.firstOrNull { route ->
                val own = route.text("path").trim('/').split('/')
                route.text("method") == request.method.name && own.size == path.size &&
                    own.zip(path).all { (a, b) -> a.startsWith("{") || a == b } &&
                    route["query"]?.jsonObject.orEmpty().all { (key, value) -> query[key] == value.jsonPrimitive.content } &&
                    route["body"]?.jsonObject.orEmpty().all { (key, value) -> (request.body as? JsonObject)?.get(key) == value }
            }
            if (route != null) {
                val answer = json("$name/${route.text("file")}")
                val status = answer["status"]?.jsonPrimitive?.intOrNull ?: 200
                check(status < 300) { "${route.text("file")} is a failure" }
                return answer["body"] as? JsonObject ?: JsonObject(emptyMap())
            }
            name = index["extends"]?.jsonPrimitive?.contentOrNull
        }
        throw failure(ApiErrorCode.NOT_FOUND, status = 404)
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    @Suppress("UNCHECKED_CAST")
    private fun <T> read(request: ApiRequest<T>, data: JsonElement): T =
        if (request.response.descriptor == Unit.serializer().descriptor) Unit as T else RcJson.decodeFromJsonElement(request.response, data)

    /** From a minute ago, unless [keep] has just put it there. */
    @Suppress("UNCHECKED_CAST")
    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? =
        if (request.address in kept) ApiResponse(kept[request.address] as T, savedAt = savedAt) else null

    private val ApiRequest<*>.address get() = "$path?$query"

    var savedAt = System.currentTimeMillis()

    override suspend fun <T> keep(request: ApiRequest<T>, value: T) {
        kept[request.address] = value
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()

    override suspend fun clearCache() = kept.clear()
}

internal class FakeOutbox : Outbox {
    override val waiting = MutableStateFlow(0)
    override val results = MutableSharedFlow<OutboxResult>(extraBufferCapacity = 8)
    val added = mutableListOf<OutboxEntry>()
    var isFull = false

    override suspend fun entries(stream: String) = added.filter { it.stream == stream }

    override suspend fun add(entry: OutboxEntry) {
        check(!isFull) { "no room on the phone" }
        added += entry
        waiting.value = added.size
    }

    /** What a flush waits for. */
    var flushing: suspend () -> Unit = {}

    override suspend fun flush(timeoutMillis: Long): Boolean {
        flushing()
        return true
    }

    /** The server has them all. */
    fun delivered() {
        added.clear()
        waiting.value = 0
    }

    override suspend fun clear() = added.clear()
}

internal class FakeSession(due: Int = 10) : SessionStore {
    override val state = MutableStateFlow<SessionState>(SessionState.Loading)
    var badges = Badges(bankDue = due, trainDot = true, weaknessReady = true)

    override suspend fun refresh() = Unit

    override fun editBadges(change: (Badges) -> Badges) {
        badges = change(badges)
    }

    override suspend fun signOut() = Unit
}

internal class FakeAnalytics : Analytics {
    val events = mutableListOf<Pair<String, Map<String, Any?>>>()

    fun named(name: String) = events.filter { it.first == name }.map { it.second }

    override fun track(name: String, properties: Map<String, Any?>) {
        events += name to properties
    }

    override fun screen(path: String) = Unit

    override fun identify(userRef: String) = Unit

    override fun reset() = Unit
}

/** The evening of the recorded answers; it goes on with the time of the test. */
internal class FakeClock(private val passed: () -> Long) : ServerClock {
    var start = Instant.parse("2026-12-24T18:30:00Z").toEpochMilli()
    override val offsetMillis = MutableStateFlow(0L)

    override fun nowMillis() = start + passed()

    override fun deviceMillis() = passed()

    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
}

internal class FakeSystem : SystemStatus {
    override val notice = MutableStateFlow<SystemNotice?>(null)
    override val updateRequired = MutableStateFlow<UpdateRequired?>(null)
    override val newVersion = MutableStateFlow<UpdateRequired?>(null)
    override val online = MutableStateFlow(true)

    override suspend fun refresh() = Unit
}

/** Everything a view model of this module asks for. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class Bench(val scope: TestScope, scenario: String = "member-default") {
    val api = RecordedApi(scenario)
    val outbox = FakeOutbox()
    val session = FakeSession()
    val analytics = FakeAnalytics()
    val clock = FakeClock { scope.testScheduler.currentTime }
    val system = FakeSystem()
    val cues = mutableListOf<Any>()
    private val sounds = object : SoundPlayer {
        override fun prepare() = Unit

        override fun play(cue: SoundCue, byOpponent: Boolean) {
            cues += cue
        }
    }
    val haptics = object : Haptics {
        override fun perform(cue: HapticCue) {
            cues += cue
        }
    }
    val kit = TrainKit(api, outbox, session, analytics, clock, sounds, haptics, system, scope.backgroundScope)
    val starter = SessionStarter(api, analytics, clock)

    val sentEvents = MutableSharedFlow<UserEvent>(extraBufferCapacity = 8)
    val resync = MutableSharedFlow<Unit>(extraBufferCapacity = 8)
    val events = mockk<UserEvents> {
        every { events } returns sentEvents
        every { resync } returns this@Bench.resync
    }

    suspend fun session(ref: String): TrainSession = api.send(TrainApi.session(ref)).data

    suspend fun bank() = api.send(TrainApi.bank()).data

    suspend fun today() = api.send(TrainApi.today()).data

    suspend fun weakness() = api.send(TrainApi.weakness()).data

    suspend fun badges() = api.send(MeApi.badges()).data
}

/** The main thread is the test's own, until the last job of a view model has run. */
@OptIn(ExperimentalCoroutinesApi::class)
internal fun bench(scenario: String = "member-default", test: suspend Bench.(CoroutineScope) -> Unit) {
    Dispatchers.setMain(StandardTestDispatcher())
    try {
        runTest { Bench(this, scenario).test(backgroundScope) }
    } finally {
        Dispatchers.resetMain()
    }
}
