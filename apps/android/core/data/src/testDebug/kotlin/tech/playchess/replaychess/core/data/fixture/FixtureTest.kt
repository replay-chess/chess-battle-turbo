@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.fixture

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.PolymorphicKind
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiContract
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiFormat
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.CoachEvent
import tech.playchess.replaychess.core.data.api.CoachStream
import tech.playchess.replaychess.core.data.api.EndpointSamples
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.http.HttpApiClient
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.CoachKind
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.RcJsonWithNulls
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DataFile
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.application
import java.io.File

/** Every answer of `packages/native-fixtures` against the type the app reads it with. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class FixtureTest {
    private val folder = File(ApiContract.repository, "packages/native-fixtures/scenarios")
    private val files = FixtureFiles { path -> File(folder, path).takeIf(File::exists)?.readText() }
    private val scenarios = folder.listFiles { file -> File(file, "index.json").exists() }.orEmpty().map { checkNotNull(files.scenario(it.name)) }

    private class Sample(val name: String, val type: KSerializer<*>, val data: JsonElement)

    /** Which of our requests reads the answer of a route. More than one: an endpoint with two shapes, such as a session. */
    private fun requestsFor(route: FixtureFiles.Route): List<ApiRequest<*>> {
        val path = route.path.trim('/').split('/')
        val operation = ApiContract.operations.filter { it.matches(route.method, path) }.maxByOrNull { it.exactness } ?: return emptyList()
        return EndpointSamples.all.filter { ApiContract.operationOf(it) == operation }
    }

    private val samples: List<Sample> by lazy {
        scenarios.flatMap { scenario ->
            val own = scenario.chain.first()
            own.routes.filter { it.kind != "sse" }.flatMap { route ->
                val request = requestsFor(route).firstOrNull() ?: return@flatMap emptyList()
                if (request.format != ApiFormat.Json) return@flatMap emptyList()
                (listOf(route.file) + route.then).mapNotNull { file ->
                    val answer = RcJson.decodeFromJsonElement(FixtureFiles.Answer.serializer(), checkNotNull(scenario.json(own.scenario, file)))
                    val data = (answer.body as? JsonObject)?.get("data")
                    if (answer.status !in 200..299 || data == null) null else Sample("${own.scenario}/$file", request.response, data)
                }
            }
        }
    }

    @Test
    fun `every answer of every scenario can be read`() {
        assertEquals(30, scenarios.size)
        assertTrue("${samples.size}", samples.size > 900)
        val problems = samples.mapNotNull { sample ->
            runCatching { RcJson.decodeFromJsonElement(sample.type, sample.data) }.exceptionOrNull()?.let { "${sample.name}: ${it.message?.take(200)}" }
        }
        assertTrue(problems.joinToString("\n", "${problems.size} of ${samples.size}\n"), problems.isEmpty())
    }

    /** What we read, written out again, has every value of the answer: a wrong name would only show as a default value. */
    @Test
    fun `nothing is lost on the way`() {
        val problems = samples.flatMap { sample ->
            @Suppress("UNCHECKED_CAST")
            val type = sample.type as KSerializer<Any?>
            val again = RcJsonWithNulls.encodeToJsonElement(type, RcJson.decodeFromJsonElement(type, sample.data))
            missing("", sample.data, again).map { "${sample.name.substringAfter('/').substringBefore("__")}: $it" }
        }.distinct().filter { problem -> LEFT_OUT.none { it.containsMatchIn(problem) } }
        assertTrue(problems.take(80).joinToString("\n", "${problems.size} problems\n"), problems.isEmpty())
    }

    private fun missing(at: String, sent: JsonElement, read: JsonElement?): List<String> = when {
        sent is JsonNull -> emptyList()
        read == null || read is JsonNull -> listOf("$at is not read")
        sent is JsonObject && read is JsonObject -> sent.flatMap { (name, value) -> missing("$at.${if (name.matches(NAME)) name else "*"}", value, read[name]) }
        sent is JsonArray && read is JsonArray ->
            if (sent.size != read.size) listOf("$at has ${read.size} of ${sent.size} items") else sent.zip(read).flatMap { (a, b) -> missing("$at[]", a, b) }
        sent is JsonPrimitive && read is JsonPrimitive ->
            if (sent.content.equals(read.content, ignoreCase = true) || (!sent.isString && sent.content.toDoubleOrNull() == read.content.toDoubleOrNull())) emptyList() else listOf("$at is $read, not $sent")
        else -> listOf("$at has another form")
    }

    @Test
    fun `new fields and new values from a newer server do no harm`() {
        var broken = 0
        val problems = samples.distinctBy { it.data }.flatMap { sample ->
            val withFields = sample.data.withNewFields(sample.type.descriptor)
            val withValues = enumPaths(sample.type.descriptor).map { path ->
                path to sample.data.map("") { at, value -> if (at == path && value is JsonPrimitive && value.isString) JsonPrimitive("zz_new") else value }
            }
            (listOf("fields" to withFields) + withValues).mapNotNull { (what, data) ->
                broken++
                runCatching { RcJson.decodeFromJsonElement(sample.type, data) }.exceptionOrNull()?.let { "${sample.name} $what: ${it.message?.take(160)}" }
            }
        }
        assertTrue("$broken", broken > 2_000)
        assertTrue(problems.take(40).joinToString("\n", "${problems.size} of $broken\n"), problems.isEmpty())
    }

    /** One more field in every object. A record, whose names are data, stays as it is. */
    private fun JsonElement.withNewFields(type: SerialDescriptor): JsonElement = when {
        this is JsonObject && type.kind == StructureKind.CLASS -> JsonObject(
            mapValues { (name, value) ->
                val index = type.getElementIndex(name)
                if (index < 0) value else value.withNewFields(type.getElementDescriptor(index))
            } + ("zzNew" to JsonObject(mapOf("a" to JsonPrimitive(1)))),
        )
        this is JsonObject && type.kind == PolymorphicKind.SEALED -> JsonObject(this + ("zzNew" to JsonPrimitive(1)))
        this is JsonObject && type.kind == StructureKind.MAP -> JsonObject(mapValues { (_, value) -> value.withNewFields(type.getElementDescriptor(1)) })
        this is JsonArray && type.kind == StructureKind.LIST -> JsonArray(map { it.withNewFields(type.getElementDescriptor(0)) })
        else -> this
    }

    private fun JsonElement.map(at: String, change: (String, JsonElement) -> JsonElement): JsonElement = change(
        at,
        when (this) {
            is JsonObject -> JsonObject(mapValues { (name, value) -> value.map("$at.$name", change) })
            is JsonArray -> JsonArray(map { it.map("$at[]", change) })
            else -> this
        },
    )

    /** Where a type has one of our enums. Tags of a sealed type are not among them. */
    private fun enumPaths(type: SerialDescriptor, at: String = "", depth: Int = 0): List<String> = when {
        depth > 9 -> emptyList()
        ApiContract.isWireEnum(type) -> listOf(at)
        type.kind == StructureKind.CLASS -> (0 until type.elementsCount).flatMap { enumPaths(type.getElementDescriptor(it), "$at.${type.getElementName(it)}", depth + 1) }
        type.kind == StructureKind.LIST -> enumPaths(type.getElementDescriptor(0), "$at[]", depth + 1)
        else -> emptyList()
    }

    // The server of the fixtures

    private val log = mutableListOf<String>()

    private fun server(name: String) = FixtureServer(checkNotNull(files.scenario(name)), log::add) { }

    private fun ask(server: FixtureServer, path: String, method: String = "GET", body: String? = null) =
        OkHttpClient.Builder().addInterceptor(server).build()
            .newCall(Request.Builder().url("https://x.test$path").method(method, body?.toRequestBody()).build()).execute()
            .use { it.code to it.body.string() }

    @Test
    fun `a scenario answers itself, then the one below it, then with 404`() {
        assertEquals("member-default", files.scenario("member")?.name)
        assertEquals(null, files.scenario("nobody"))
        val nonMember = server("nonmember")
        assertTrue(""""paywall":true""" in ask(nonMember, "/api/me/").second)
        assertEquals(200, ask(nonMember, "/api/catalog/lessons?x=1").first)
        assertEquals(404 to "not_found", ask(nonMember, "/api/me/nothing?a=b").run { first to RcJson.parseToJsonElement(second).jsonObject.getValue("error").jsonObject.getValue("code").let { (it as JsonPrimitive).content } })
        assertEquals(listOf("No fixture: GET /api/me/nothing?a=b"), log)
    }

    @Test
    fun `segments are decoded, queries and bodies choose, polling moves on`() {
        val server = server("member")
        val endgames = ask(server, "/api/train/bank?view=all&phase=endgame").second
        assertTrue(endgames != ask(server, "/api/train/bank?view=all&phase=opening").second)
        assertEquals(ask(server, "/api/train/bank"), ask(server, "/api/train/bank?view=due"))
        assertEquals(ask(server, "/api/players/vera_b"), ask(server, "/api/players/vera%5Fb/"))
        val turns = (1..4).map { ask(server, "/api/import/status").second }
        assertEquals(3, turns.distinct().size)
        assertEquals(turns[2], turns[3])
        val plain = ask(server, "/api/games", "POST", """{"mode":"BOT"}""").second
        assertTrue(plain != ask(server, "/api/games", "POST", """{"mode":"LEGEND_BOT"}""").second)
    }

    private fun client(scenario: String) = HttpApiClient(
        siteOrigin = "https://site.test",
        clientHeader = "android/1.0.0 (1)",
        auth = FakeAuth(),
        answers = AnswerStore(DataFile(application)),
        signals = ApiSignals(),
        network = { true },
        io = kotlinx.coroutines.Dispatchers.IO,
        interceptors = setOf(server(scenario)),
    )

    @Test
    fun `the client over a scenario`() = runBlocking {
        val client = client("member")
        assertEquals("knightowl_88", client.send(MeApi.me()).data.user.name)
        val changed = client.send(MeApi.savePreferences(buildJsonObject { putJsonObject("board") { put("theme", "walnut") } }, 1)).data
        assertEquals(BoardTheme.Walnut, changed.prefs.board.theme)
        val attempts = listOf("a1", "a2", "a3").map { buildJsonObject { put("clientAttemptId", it) } }
        assertEquals(listOf("a1", "a2", "a3"), client.send(TrainApi.attempts(attempts)).data.results.map { it.clientAttemptId })
        assertNotNull(client.cached(MeApi.me()))
    }

    @Test
    fun `every stream of the coach can be read to its end`() = runBlocking {
        val streams = scenarios.flatMap { it.chain.first().routes }.filter { it.kind == "sse" }.flatMap { listOf(it.file) + it.then }.distinct()
        assertTrue("$streams", streams.size >= 8)
        val coach = CoachStream(client("member"))
        fun ask(question: String, kind: CoachKind = CoachKind.Typed) = coach.ask(CoachQuestion("3f2b8c1e-9d4a-4c6b-8f10-2a7e5d9c4b31", kind = kind, question = question))
        val normal = ask("Why?").toList()
        assertTrue(normal.first() is CoachEvent.Started && normal.last() is CoachEvent.Finished)
        assertEquals(4, normal.count { it is CoachEvent.Sentence })
        assertTrue(normal.any { it is CoachEvent.Annotated } && normal.any { it is CoachEvent.Quota })
        assertTrue(ask("test retraction").toList().any { it is CoachEvent.Retracted })
        assertTrue(ask("test error").toList().last() is CoachEvent.Failed)
        assertTrue(ask("test fallback").toList().any { it is CoachEvent.FellBack })
        assertTrue(ask("e4?", CoachKind.WhatIf).toList().last() is CoachEvent.Finished)
        val seen = mutableListOf<CoachEvent>()
        val error = try {
            ask("test cut").collect { seen += it }
            null
        } catch (e: ApiException) {
            e.error.code
        }
        assertEquals(ApiErrorCode.NETWORK, error)
        assertEquals(2, seen.count { it is CoachEvent.Sentence })
    }

    /** An address with a name or a number in it has an answer for some of them only. */
    @Test
    fun `every call the app can make has an answer`() {
        val routes = scenarios.first { it.name == "member-default" }.chain.flatMap { it.routes }
        val without = EndpointSamples.all.filter { request ->
            val operation = checkNotNull(ApiContract.operationOf(request)) { "${request.method} ${request.path}" }
            routes.none { operation.matches(it.method, it.path.trim('/').split('/')) }
        }
        assertEquals(emptyList<String>(), without.map { "${it.method} ${it.path}" }.distinct())
    }

    private companion object {
        val NAME = Regex("[A-Za-z][A-Za-z0-9_]*")

        /** Fields the app has no use for; the contract test has the same list with the reasons. */
        val LEFT_OUT = listOf(Regex("GET_api_health.json: .(db|engine|features|schema)"), Regex("preferences.json: .prefs.v "), Regex("refresh.json: .legacy "))
    }
}
