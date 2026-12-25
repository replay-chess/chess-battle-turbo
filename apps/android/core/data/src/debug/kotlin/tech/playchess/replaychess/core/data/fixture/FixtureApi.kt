package tech.playchess.replaychess.core.data.fixture

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.asFlow
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiFormat
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.api.apiGet
import tech.playchess.replaychess.core.data.http.ErrorParser
import tech.playchess.replaychess.core.data.model.RcJson
import java.io.File

/**
 * The API of a scenario for the tests of a feature: no network, no Android and no waiting.
 *
 * ```
 * val api = FixtureApi("member-default")
 * api.on("/api/reports") { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
 * api.on("/api/me/blocks") { JsonArray(emptyList()) }     // the `data` of the answer
 * …
 * assertEquals(1, api.sentTo("/api/reports").size)
 * ```
 */
class FixtureApi(scenario: String = "member-default") : ApiClient {
    private val scenario = requireNotNull(FixtureFiles { path -> File(folder, path).takeIf(File::isFile)?.readText() }.scenario(scenario)) {
        "No fixture scenario \"$scenario\""
    }
    private val used = mutableMapOf<FixtureFiles.Route, Int>()
    private val own = mutableMapOf<String, suspend (ApiRequest<*>) -> JsonElement>()

    val sent = mutableListOf<ApiRequest<*>>()
    val uploads = mutableListOf<Pair<String, ByteArray>>()

    /** Answers [path] with this `data` from now on. Throw an [ApiException] and the call fails. */
    fun on(path: String, answer: suspend (ApiRequest<*>) -> JsonElement) {
        own[path] = answer
    }

    fun sentTo(path: String): List<ApiRequest<*>> = sent.filter { it.path == path }

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        own[request.path]?.let { return decode(request, 200, JsonObject(mapOf("data" to it(request)))) }
        val answer = answer(request) ?: throw ApiException(ApiError(ApiErrorCode.NOT_FOUND, "No fixture for ${request.path}", 404))
        if (answer.status !in 200..299) {
            throw ApiException(ErrorParser.parse(answer.status, answer.text, null, answer.headers["Retry-After"]))
        }
        return decode(request, answer.status, answer.body)
    }

    private fun answer(request: ApiRequest<*>): FixtureFiles.Answer? {
        val path = request.path.split('/').filter(String::isNotEmpty)
        val body = request.body as? JsonObject
        for (index in scenario.chain) {
            val route = index.routes.firstOrNull { it.matches(request.method.name, path, request.query.toMap(), body) } ?: continue
            val turn = used.getOrDefault(route, 0)
            used[route] = turn + 1
            val file = if (turn == 0 || route.then.isEmpty()) route.file else route.then[(turn - 1).coerceAtMost(route.then.lastIndex)]
            val answer = RcJson.decodeFromJsonElement(FixtureFiles.Answer.serializer(), checkNotNull(scenario.json(index.scenario, file)))
            return answer.copy(body = route.echo.fold(answer.body) { now, echo -> echo.apply(now, body) })
        }
        return null
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T> decode(request: ApiRequest<T>, status: Int, body: JsonElement): ApiResponse<T> {
        val type = request.response
        if (type.descriptor == Unit.serializer().descriptor) return ApiResponse(Unit as T, status)
        if (request.format != ApiFormat.Json) return ApiResponse((body as JsonPrimitive).content as T, status)
        val root = body as JsonObject
        val data = root.getValue("data")
        val meta = root["meta"] as? JsonObject
        return ApiResponse(
            data = if (data is JsonNull && type.descriptor.isNullable) null as T else RcJson.decodeFromJsonElement(type, data),
            status = status,
            nextCursor = (meta?.get("nextCursor") as? JsonPrimitive)?.contentOrNull,
            total = (meta?.get("total") as? JsonPrimitive)?.intOrNull,
            meta = meta,
        )
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> =
        answer(request)?.events.orEmpty().map { ServerEvent(it.event, it.data.toString(), it.id) }.asFlow()

    override suspend fun upload(url: String, headers: Map<String, String>, bytes: ByteArray) {
        uploads += url to bytes
        own[url]?.let { answer -> val _ = answer(UPLOAD) }
    }

    override suspend fun clearCache() = Unit

    private companion object {
        val UPLOAD = apiGet<Unit>("/upload")

        /** Tests run in the folder of their module. */
        val folder: File = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "packages/native-fixtures/scenarios") }
            .first(File::isDirectory)
    }
}
