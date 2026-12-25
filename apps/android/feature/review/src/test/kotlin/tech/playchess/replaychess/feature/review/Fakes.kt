package tech.playchess.replaychess.feature.review

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.engine.EngineState
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.PersonFiles
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.realtime.user.UserEvent
import java.io.File
import java.net.URLDecoder

/** The answers of `packages/native-fixtures`: a scenario and the ones it extends. */
internal class Fixtures(scenario: String = "member-default") {
    private class Folder(val dir: File, val routes: JsonArray)

    private val chain: List<Folder> = generateSequence(open(scenario)) { (_, parent) -> parent?.let(::open) }.map { it.first }.toList()

    private fun open(name: String): Pair<Folder, String?> {
        val dir = File(System.getProperty("rc.repo"), "packages/native-fixtures/scenarios/$name")
        val index = RcJson.parseToJsonElement(File(dir, "index.json").readText()).jsonObject
        return Folder(dir, index.getValue("routes").jsonArray) to index["extends"]?.jsonPrimitive?.contentOrNull
    }

    /** Status and body. */
    fun answer(method: String, path: String, query: Map<String, String> = emptyMap()): Pair<Int, JsonObject> {
        for (folder in chain) {
            val route = folder.routes.map { it.jsonObject }.firstOrNull { matches(it, method, path, query) } ?: continue
            val answer = RcJson.parseToJsonElement(File(folder.dir, route.getValue("file").jsonPrimitive.content).readText()).jsonObject
            return (answer.getValue("status").jsonPrimitive.intOrNull ?: 200) to (answer["body"] as? JsonObject ?: JsonObject(emptyMap()))
        }
        return 404 to RcJson.parseToJsonElement("""{"error":{"code":"not_found","message":"Not found."}}""").jsonObject
    }

    private fun matches(route: JsonObject, method: String, path: String, query: Map<String, String>): Boolean {
        val wanted = route.getValue("path").jsonPrimitive.content.split('/')
        val asked = path.split('/').map { URLDecoder.decode(it, "UTF-8") }
        return route.getValue("method").jsonPrimitive.content == method && "body" !in route && wanted.size == asked.size &&
            wanted.zip(asked).all { (a, b) -> a == b || a.startsWith("{") && b.isNotEmpty() } &&
            (route["query"] as? JsonObject).orEmpty().all { (name, value) ->
                value.jsonPrimitive.content.let { if (it == "*") !query[name].isNullOrEmpty() else query[name] == it }
            }
    }
}

/** An API that answers from the fixtures. */
internal class FakeApi(scenario: String = "member-default") : ApiClient {
    var fixtures = Fixtures(scenario)

    /** Not null: every request fails like this. */
    var problem: ApiError? = null

    /** The requests whose path contains the text fail. */
    val problems = mutableMapOf<String, ApiError>()

    /** Other data for the requests whose path contains the text. */
    val answers = mutableMapOf<String, (ApiRequest<*>, JsonElement) -> JsonElement>()

    /** The phone kept an answer from before. */
    var keeps = false

    /** Not null: requests wait for it. */
    var gate: CompletableDeferred<Unit>? = null

    val sent = mutableListOf<ApiRequest<*>>()

    val paths: List<String>
        get() = sent.map { request ->
            val query = request.query.joinToString("&") { "${it.first}=${it.second}" }
            "${request.method} ${request.path}" + if (query.isEmpty()) "" else "?$query"
        }

    fun count(part: String): Int = paths.count { part in it }

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        gate?.await()
        val failure = problem ?: problems.entries.firstOrNull { it.key in request.path }?.value
        failure?.let { throw ApiException(it) }
        return answer(request)
    }

    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = if (keeps) answer(request) else null

    private fun <T> answer(request: ApiRequest<T>): ApiResponse<T> {
        val (status, body) = fixtures.answer(request.method.name, request.path, request.query.toMap())
        if (status >= 400) {
            val error = body["error"]?.jsonObject
            throw ApiException(
                ApiError(
                    error?.get("code")?.jsonPrimitive?.contentOrNull ?: ApiErrorCode.INTERNAL,
                    status = status,
                    details = error?.get("details") as? JsonObject,
                ),
            )
        }
        val meta = body["meta"] as? JsonObject
        val data = body["data"] ?: JsonObject(emptyMap())
        val changed = answers.entries.firstOrNull { it.key in request.path }?.value?.invoke(request, data) ?: data
        return ApiResponse(
            RcJson.decodeFromJsonElement(request.response, changed),
            status,
            nextCursor = meta?.get("nextCursor")?.jsonPrimitive?.contentOrNull,
            total = meta?.get("total")?.jsonPrimitive?.intOrNull,
            meta = meta,
        )
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()

    override suspend fun clearCache() = Unit

    companion object {
        val OFFLINE = ApiError(ApiErrorCode.OFFLINE)
        val BROKEN = ApiError(ApiErrorCode.INTERNAL, status = 500)
        val GONE = ApiError(ApiErrorCode.GONE, status = 410)
        val CONFLICT = ApiError(ApiErrorCode.CONFLICT, status = 409)
        val NOT_FOUND = ApiError(ApiErrorCode.NOT_FOUND, status = 404)
        val NO_MEMBER = ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402)
    }
}

/** The answer with other fields. */
internal fun JsonElement.with(vararg fields: Pair<String, JsonElement>): JsonElement = JsonObject(jsonObject + fields)

internal class FakeSession(start: SessionState) : SessionStore {
    override val state = MutableStateFlow(start)

    override suspend fun refresh() = Unit

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }

    companion object {
        /** The session of a scenario. */
        fun of(scenario: String = "member-default"): FakeSession {
            val (_, body) = Fixtures(scenario).answer("GET", "/api/me")
            return FakeSession(SessionState.SignedIn(RcJson.decodeFromJsonElement(MeData.serializer(), body.getValue("data"))))
        }
    }
}

/** 2026-12-24T18:30:00Z, like the fixtures, and on with the test's own time. */
internal class FakeClock(private val passed: () -> Long = { 0 }) : ServerClock {
    override fun nowMillis(): Long = START + passed()
    override val offsetMillis: StateFlow<Long> = MutableStateFlow(0)
    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    override fun deviceMillis(): Long = nowMillis()

    companion object {
        const val START = 1_798_137_000_000L
    }
}

internal class FakeAnalytics : Analytics {
    val names = mutableListOf<String>()

    override fun track(name: String, properties: Map<String, Any?>) {
        names += name
    }

    override fun screen(path: String) = Unit
    override fun identify(userRef: String) = Unit
    override fun reset() = Unit
}

/** Notes what was heard and felt. */
internal class FakeSenses : SoundPlayer, Haptics {
    val sounds = mutableListOf<SoundCue>()
    val haptics = mutableListOf<HapticCue>()

    override fun prepare() = Unit

    override fun play(cue: SoundCue, byOpponent: Boolean) {
        sounds += cue
    }

    override fun perform(cue: HapticCue) {
        haptics += cue
    }
}

internal class FakeOutbox : Outbox {
    val added = mutableListOf<OutboxEntry>()
    var flushes = 0

    override val waiting: StateFlow<Int> = MutableStateFlow(0)
    override val results = MutableSharedFlow<OutboxResult>()

    override suspend fun entries(stream: String): List<OutboxEntry> = added.filter { it.stream == stream }

    override suspend fun add(entry: OutboxEntry) {
        added += entry
    }

    override suspend fun flush(timeoutMillis: Long): Boolean {
        flushes++
        return true
    }

    override suspend fun clear() = added.clear()
}

internal class FakeRealtime : Realtime {
    override val status = MutableStateFlow(RealtimeStatus.Live)
    override val auth: StateFlow<RealtimeAuth> = MutableStateFlow(RealtimeAuth.Ok)

    override fun hold(reason: RealtimeHold): AutoCloseable = AutoCloseable { }
    override fun events(name: String): Flow<JsonObject> = emptyFlow()
    override suspend fun command(name: String, payload: JsonObject, timeoutMillis: Long): CommandResult = awaitCancellation()
    override fun onEveryConnect(join: suspend () -> Unit): AutoCloseable = AutoCloseable { }
}

/** What the server says to the open screens. */
internal class FakeNews {
    val events = MutableSharedFlow<UserEvent>(extraBufferCapacity = 16)
    val resync = MutableSharedFlow<Unit>(extraBufferCapacity = 16)
    val news = GameNews(events, resync)
}

internal class FakePrefs(start: Preferences = Preferences()) : PreferencesStore {
    override val preferences = MutableStateFlow(start)
    override val sync = MutableStateFlow(PreferencesSync.Idle)
    override val device = MutableStateFlow(DevicePreferences())

    override fun update(change: (Preferences) -> Preferences) {
        preferences.value = change(preferences.value)
    }

    override fun updateDevice(change: (DevicePreferences) -> DevicePreferences) {
        device.value = change(device.value)
    }

    override suspend fun refresh() = Unit
    override suspend fun flush() = Unit
}

internal class FakeFiles : PersonFiles {
    val files = mutableMapOf<String, String>()

    override suspend fun read(name: String): String? = files[name]

    override suspend fun write(name: String, text: String?) {
        if (text == null) files.remove(name) else files[name] = text
    }
}

/** Plays the moves it is told to, in their order, after [thinkMillis]. */
internal class FakeEngine(vararg moves: String) : EngineHost {
    private val moves = ArrayDeque(moves.toList())
    override val state: StateFlow<EngineState> = MutableStateFlow(EngineState.Ready)
    val asked = mutableListOf<EngineRequest>()
    var holds = 0
    var thinkMillis = 100L

    /** It does not start, or it hangs. */
    var isBroken = false

    override fun hold(): AutoCloseable {
        holds++
        return AutoCloseable { holds-- }
    }

    override suspend fun newGame() {
        if (isBroken) throw EngineException("no engine")
    }

    override suspend fun search(request: EngineRequest): List<EngineLine> {
        asked += request
        delay(thinkMillis)
        if (isBroken) throw EngineException("no answer")
        return listOf(EngineLine(moves.removeFirst(), mateIn = null, centipawns = 20, depth = 12))
    }

    override fun stop() = Unit
}

/** View models run on the clock of the test. */
@OptIn(ExperimentalCoroutinesApi::class)
class MainRule(val dispatcher: TestDispatcher = StandardTestDispatcher()) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)

    override fun finished(description: Description) = Dispatchers.resetMain()
}
