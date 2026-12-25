package tech.playchess.replaychess.feature.learn

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SystemNotice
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
import tech.playchess.replaychess.feature.learn.lesson.LessonMemories
import tech.playchess.replaychess.feature.learn.lesson.LessonMemory
import java.io.File
import java.net.URLDecoder

/** The answers of `packages/native-fixtures`: a scenario and the ones it extends. */
internal class Fixtures(scenario: String = "member-default") {
    private class Folder(val dir: File, val routes: JsonArray)

    private val chain: List<Folder> = generateSequence(open(scenario)) { (folder, parent) -> parent?.let(::open) }.map { it.first }.toList()

    private fun open(name: String): Pair<Folder, String?> {
        val dir = File(System.getProperty("rc.repo"), "packages/native-fixtures/scenarios/$name")
        val index = RcJson.parseToJsonElement(File(dir, "index.json").readText()).jsonObject
        return Folder(dir, index.getValue("routes").jsonArray) to index["extends"]?.jsonPrimitive?.contentOrNull
    }

    /** Status and body. */
    fun answer(method: String, path: String, query: Map<String, String> = emptyMap()): Pair<Int, JsonObject> {
        for (folder in chain) {
            val route = folder.routes.map { it.jsonObject }.firstOrNull { matches(it, method, path, query) } ?: continue
            val file = File(folder.dir, route.getValue("file").jsonPrimitive.content)
            val answer = RcJson.parseToJsonElement(file.readText()).jsonObject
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

    /** What the phone kept from before. */
    var keeps = false

    /** Not null: requests wait for it. */
    var gate: CompletableDeferred<Unit>? = null

    val sent = mutableListOf<ApiRequest<*>>()

    val paths: List<String> get() = sent.map { request -> request.path + request.query.joinToString("&", "?") { "${it.first}=${it.second}" }.takeIf { it.length > 1 }.orEmpty() }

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
        return ApiResponse(
            RcJson.decodeFromJsonElement(request.response, body.getValue("data")),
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
    }
}

internal class FakeSession(start: SessionState) : SessionStore {
    override val state = MutableStateFlow(start)

    override suspend fun refresh() = Unit

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }

    companion object {
        /** The session of a scenario. */
        fun state(scenario: String = "member-default"): SessionState {
            val (status, body) = Fixtures(scenario).answer("GET", "/api/me")
            if (status != 200) return SessionState.SignedOut
            return SessionState.SignedIn(RcJson.decodeFromJsonElement(MeData.serializer(), body.getValue("data")))
        }

        fun of(scenario: String) = FakeSession(state(scenario))
    }
}

internal class FakeStatus : SystemStatus {
    override val notice: StateFlow<SystemNotice?> = MutableStateFlow(null)
    override val updateRequired: StateFlow<UpdateRequired?> = MutableStateFlow(null)
    override val newVersion: StateFlow<UpdateRequired?> = MutableStateFlow(null)
    override val online = MutableStateFlow(true)

    override suspend fun refresh() = Unit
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
    val events = mutableListOf<Pair<String, Map<String, Any?>>>()
    val names: List<String> get() = events.map { it.first }

    override fun track(name: String, properties: Map<String, Any?>) {
        events += name to properties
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

    /** What still waits. */
    var kept = mutableListOf<OutboxEntry>()

    /** What the server says to an entry; null: it cannot be reached. */
    var server: (OutboxEntry) -> OutboxResult? = { null }

    override val waiting: StateFlow<Int> = MutableStateFlow(0)
    override val results = MutableSharedFlow<OutboxResult>(extraBufferCapacity = 64)

    override suspend fun entries(stream: String): List<OutboxEntry> = kept.filter { it.stream == stream }

    override suspend fun add(entry: OutboxEntry) {
        added += entry
        kept.removeAll { it.id == entry.id }
        kept += entry
    }

    override suspend fun flush(timeoutMillis: Long): Boolean {
        for (entry in kept.toList()) {
            val answer = server(entry) ?: continue
            kept.remove(entry)
            results.emit(answer)
        }
        return kept.isEmpty()
    }

    override suspend fun clear() = kept.clear()
}

internal class FakeMemories : LessonMemories {
    val kept = mutableMapOf<String, LessonMemory>()

    override suspend fun read(person: String, lesson: String): LessonMemory? = kept["$person/$lesson"]

    override fun write(person: String, lesson: String, memory: LessonMemory?) {
        if (memory == null) kept.remove("$person/$lesson") else kept["$person/$lesson"] = memory
    }
}

/** View models run on the clock of the test. */
@OptIn(ExperimentalCoroutinesApi::class)
class MainRule(val dispatcher: TestDispatcher = StandardTestDispatcher()) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)

    override fun finished(description: Description) = Dispatchers.resetMain()
}
