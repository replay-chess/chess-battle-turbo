package tech.playchess.replaychess.core.data.api

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachDone
import tech.playchess.replaychess.core.data.model.CoachFailure
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachMeta
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.CoachRetraction
import tech.playchess.replaychess.core.data.model.CoachWork
import tech.playchess.replaychess.core.data.model.StreamedSentence
import java.io.File

/** Our endpoints, bodies and types against the document that the web app writes from its zod contracts. */
class EndpointContractTest {
    private val samples = EndpointSamples.all.map { request ->
        request to checkNotNull(ApiContract.operationOf(request)) { "No such route: ${request.method} ${request.path}" }
    }

    @Test
    fun `every type reads every field and value the server sends`() {
        val problems = samples.flatMap { (request, operation) ->
            when {
                operation.isText || request.format == ApiFormat.Address -> emptyList()
                operation.answer == null -> if (request.response.descriptor.serialName == "kotlin.Unit") emptyList() else listOf("${operation.id}: no answer is described")
                else -> ApiContract.compare(operation.id, request.response.descriptor, operation.answer.jsonObject.getValue("properties").jsonObject.getValue("data"))
            }
        }
        assertNone(problems.filter { problem -> KNOWN_DIFFERENCES.none(problem::endsWith) })
    }

    @Test
    fun `every frame of the coach stream has a type`() {
        val types = mapOf(
            "meta" to CoachMeta.serializer(),
            "status" to CoachWork.serializer(),
            "sentence" to StreamedSentence.serializer(),
            "annotation" to CoachAnnotation.serializer(),
            "retract" to CoachRetraction.serializer(),
            "fallback" to CoachFallback.serializer(),
            "quota" to CoachQuota.serializer(),
            "done" to CoachDone.serializer(),
            "error" to CoachFailure.serializer(),
        )
        val frames = ApiContract.operations.single { it.id == "POST /api/coach/messages" }.frames
        assertEquals(types.keys, frames.map { it.getValue("event").jsonObject.getValue("const").jsonPrimitive.content }.toSet())
        assertNone(
            frames.flatMap {
                val name = it.getValue("event").jsonObject.getValue("const").jsonPrimitive.content
                ApiContract.compare(name, types.getValue(name).descriptor, it.getValue("data"))
            },
        )
    }

    @Test
    fun `every body is one the server takes`() {
        assertNone(
            samples.flatMap { (request, operation) ->
                val body = request.body
                when {
                    operation.id in BODY_NOT_IN_DOCUMENT -> emptyList()
                    operation.body == null -> if (body == null) emptyList() else listOf("${operation.id}: takes no body")
                    body == null -> listOf("${operation.id}: needs a body")
                    else -> ApiContract.check(operation.id, body, operation.body)
                }
            },
        )
    }

    @Test
    fun `every query is one the server takes`() {
        assertNone(
            samples.filter { it.second.id !in QUERY_NOT_IN_DOCUMENT }.flatMap { (request, operation) ->
                val sent = request.query.toMap()
                val missing = operation.query.filterValues { (it["required"] as? JsonPrimitive)?.content == "true" }.keys - sent.keys
                missing.map { "${operation.id}?$it: missing" } + sent.flatMap { (name, value) ->
                    val schema = operation.query[name]?.get("schema") ?: return@flatMap listOf("${operation.id}?$name: unknown")
                    ApiContract.check("${operation.id}?$name", typed(value, schema), schema)
                }
            },
        )
    }

    @Test
    fun `the token goes where the server wants one`() {
        assertNone(
            samples.mapNotNull { (request, operation) ->
                val expected = when (operation.auth) {
                    "public" -> ApiAuth.None
                    "optional" -> ApiAuth.Optional
                    else -> ApiAuth.Required
                }
                "${operation.id}: ${request.auth} instead of $expected".takeIf { request.auth != expected }
            },
        )
    }

    @Test
    fun `routes that need an idempotency key get one`() {
        // The document does not name the header, so the routes themselves are asked.
        val api = File(ApiContract.repository, "apps/web/app/api")
        val needed = api.walk().filter { it.name == "route.ts" && NEEDS_KEY.containsMatchIn(it.readText()) }
            .map { "/api/" + checkNotNull(it.parentFile).relativeTo(api).path.replace('[', '{').replace(']', '}') }.toSet()
        assertTrue("$needed", "/api/games" in needed)
        assertNone(
            samples.filter { (request, operation) ->
                request.method == HttpMethod.POST && operation.template in needed && request.idempotencyKey == null
            }.map { it.second.id },
        )
    }

    @Test
    fun `the app knows every route that is made for it`() {
        val used = samples.map { it.second.id }.toSet()
        val missing = ApiContract.operations.map { it.id }.filter { it !in used && NOT_FOR_THE_APP.none(it::contains) }
        assertNone(missing)
    }

    private fun typed(value: String, schema: JsonElement): JsonElement =
        when (schema.jsonObject["type"]?.let { (it as JsonPrimitive).content }) {
            "integer", "number" -> value.toLongOrNull()?.let(::JsonPrimitive) ?: JsonPrimitive(value)
            "boolean" -> JsonPrimitive(value == "1" || value == "true")
            else -> JsonPrimitive(value)
        }

    private fun assertNone(problems: List<String>) =
        assertTrue(problems.distinct().joinToString("\n", "${problems.distinct().size} problems:\n"), problems.isEmpty())

    private companion object {
        val NEEDS_KEY = Regex("""readIdempotencyKey\([^)]*required: true""")

        val KNOWN_DIFFERENCES = listOf(
            // For people who run the server.
            "/api/health.db: not read", "/api/health.engine: not read", "/api/health.features: not read", "/api/health.schema: not read",
            // Always 1.
            "/api/me/preferences.prefs.v: not read",
            // For old web clients.
            "/api/billing/refresh.legacy: not read",
            // Only in the stream, see the test of its frames.
            ".annotations.i: the server has no such field",
        )

        /** The document has no body for these two: `DeleteAccountBody` of `account.ts`, `PushClickedBody` of `notifications.ts`. */
        val BODY_NOT_IN_DOCUMENT = setOf("DELETE /api/me", "POST /api/push/clicked")

        /** Nor the query of this one: `LessonProgressQuery` of `learn.ts`, either `legend` or `scope=all`. */
        val QUERY_NOT_IN_DOCUMENT = setOf("GET /api/learn/progress")

        val NOT_FOR_THE_APP = listOf(
            "/api/admin", "/api/internal", "/api/cron", "/api/webhook", "/api/dev", "/api/healthcheck", "/api/revalidate",
            // Only a browser needs these.
            "/api/session/clear", "/api/email/unsubscribe", "/api/legacy/", "/api/accounts/lichess/start",
            "/api/accounts/lichess/callback", "POST /api/me/push-subscriptions", "/api/feedback", "GET /api/customer-portal",
            "GET /api/profile/{referenceId}", "GET /api/players/search",
            // The web shop: a membership is bought in the store (rulings R11 and R29).
            "/api/checkout", "/api/billing/activation", "/api/billing/portal", "/api/billing/iap/apple",
            "POST /api/subscription/change-plan", "/api/subscription/payment-method", "GET /api/subscription",
        )
    }
}
