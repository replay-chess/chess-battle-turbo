package tech.playchess.replaychess.feature.testing

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.model.RcJson
import java.io.File
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap

/** The answers of a scenario of `packages/native-fixtures` and of the ones it extends. The README there has the rules. */
class Fixtures(scenario: String) {
    class Answer(val status: Int, val headers: JsonObject, val body: JsonElement)

    private class Folder(val dir: File, val routes: List<JsonObject>, val parent: String?)

    private val chain = generateSequence(folder(scenario)) { it.parent?.let(::folder) }.toList()
    private val used = mutableMapOf<JsonObject, Int>()

    private fun folder(name: String): Folder = OPEN.getOrPut(name) {
        val dir = File(checkNotNull(System.getProperty("rc.repo")) { "run the tests with Gradle" }, "packages/native-fixtures/scenarios/$name")
        val index = RcJson.parseToJsonElement(File(dir, "index.json").readText()).jsonObject
        Folder(dir, (index["routes"] as? JsonArray).orEmpty().map { it.jsonObject }, index["extends"]?.jsonPrimitive?.contentOrNull)
    }

    fun answer(method: String, path: String, query: Map<String, String> = emptyMap(), body: JsonObject? = null): Answer? {
        for (folder in chain) {
            val route = folder.routes.firstOrNull { it.fits(method, path, query, body) } ?: continue
            val turn = used.getOrDefault(route, 0)
            used[route] = turn + 1
            val then = (route["then"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }
            val file = if (turn == 0 || then.isEmpty()) route.getValue("file").jsonPrimitive.content else then[(turn - 1).coerceAtMost(then.lastIndex)]
            val answer = RcJson.parseToJsonElement(File(folder.dir, file).readText()).jsonObject
            return Answer(
                answer["status"]?.jsonPrimitive?.intOrNull ?: 200,
                answer["headers"] as? JsonObject ?: JsonObject(emptyMap()),
                answer["body"] ?: JsonNull,
            )
        }
        return null
    }

    private fun JsonObject.fits(method: String, path: String, query: Map<String, String>, body: JsonObject?): Boolean {
        val wanted = getValue("path").jsonPrimitive.content.trim('/').split('/')
        val asked = path.trim('/').split('/').map { URLDecoder.decode(it, "UTF-8") }
        return getValue("method").jsonPrimitive.content == method && wanted.size == asked.size &&
            wanted.zip(asked).all { (own, given) -> if (own.startsWith("{")) given.isNotEmpty() else own == given } &&
            (this["query"] as? JsonObject).orEmpty().all { (name, value) ->
                value.jsonPrimitive.content.let { if (it == "*") !query[name].isNullOrEmpty() else query[name] == it }
            } &&
            (this["body"] as? JsonObject).orEmpty().all { (name, value) -> body?.get(name) == value }
    }

    private companion object {
        val OPEN = ConcurrentHashMap<String, Folder>()
    }
}

/** The API of a scenario: no network and no waiting. */
class FixtureClient(scenario: String = "member-default") : ApiClient {
    private val fixtures = Fixtures(scenario)

    /** Requests whose path contains the key fail like this. "" is every request. */
    val problems = mutableMapOf<String, ApiError>()

    /** What the phone kept from before: null is an empty phone. */
    var kept: Fixtures? = null

    /** Not null: requests wait for it. */
    var gate: CompletableDeferred<Unit>? = null

    private val sent = mutableListOf<ApiRequest<*>>()

    /** "GET /api/tournaments?tab=live" */
    val requests: List<String>
        get() = sent.map { request ->
            val query = request.query.joinToString("&") { (name, value) -> "$name=$value" }
            "${request.method.name} ${request.path}${if (query.isEmpty()) "" else "?$query"}"
        }

    /** The Idempotency-Keys that were sent to [path], in order. */
    fun keysOf(path: String): List<String?> = sent.filter { it.path == path }.map { it.idempotencyKey }

    /** The last body that was sent to [path]. */
    fun bodyOf(path: String): JsonObject? = sent.lastOrNull { it.path == path }?.body as? JsonObject

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        gate?.await()
        problems.entries.firstOrNull { it.key in request.path }?.let { throw ApiException(it.value) }
        return answer(fixtures, request)
    }

    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = kept?.let { answer(it, request) }

    @Suppress("UNCHECKED_CAST")
    private fun <T> answer(from: Fixtures, request: ApiRequest<T>): ApiResponse<T> {
        val answer = from.answer(request.method.name, request.path, request.query.toMap(), request.body as? JsonObject)
            ?: throw ApiException(ApiError(ApiErrorCode.NOT_FOUND, "No fixture for ${request.path}", 404))
        val root = answer.body as? JsonObject
        if (answer.status >= 400) {
            val error = root?.get("error") as? JsonObject
            throw ApiException(
                ApiError(
                    error?.get("code")?.jsonPrimitive?.contentOrNull ?: ApiErrorCode.INTERNAL,
                    status = answer.status,
                    details = error?.get("details") as? JsonObject,
                    retryAfterSeconds = answer.headers["Retry-After"]?.jsonPrimitive?.intOrNull,
                    requestId = error?.get("requestId")?.jsonPrimitive?.contentOrNull,
                ),
            )
        }
        if (request.response.descriptor == Unit.serializer().descriptor) return ApiResponse(Unit as T, answer.status)
        val meta = root?.get("meta") as? JsonObject
        return ApiResponse(
            RcJson.decodeFromJsonElement(request.response, checkNotNull(root).getValue("data")),
            answer.status,
            nextCursor = meta?.get("nextCursor")?.jsonPrimitive?.contentOrNull,
            total = meta?.get("total")?.jsonPrimitive?.intOrNull,
            meta = meta,
        )
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()

    override suspend fun clearCache() {
        kept = null
    }

    companion object {
        val OFFLINE = ApiError(ApiErrorCode.OFFLINE)
        val BROKEN = ApiError(ApiErrorCode.INTERNAL, status = 500)
    }
}
