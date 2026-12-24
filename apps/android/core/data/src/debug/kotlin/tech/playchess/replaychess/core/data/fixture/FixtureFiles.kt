package tech.playchess.replaychess.core.data.fixture

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonTransformingSerializer
import tech.playchess.replaychess.core.data.model.RcJson
import java.io.IOException

/** The scenarios of `packages/native-fixtures`, which the debug build carries as assets. The README there has the rules. */
class FixtureFiles(private val read: (path: String) -> String?) {
    constructor(context: Context) : this({ path ->
        try {
            context.assets.open("$FOLDER/$path").use { it.readBytes().decodeToString() }
        } catch (_: IOException) {
            null
        }
    })

    /** [name] or a short name for it, such as `member`. Null: there is no such scenario. */
    fun scenario(name: String): Scenario? {
        val names = read("index.json")?.let { RcJson.decodeFromString<Names>(it) } ?: return null
        val chain = generateSequence(index(names.aliases[name] ?: name)) { it.extends?.let(::index) }.take(LONGEST_CHAIN).toList()
        return if (chain.isEmpty()) null else Scenario(chain)
    }

    private fun index(name: String): Index? = read("$name/index.json")?.let { RcJson.decodeFromString<Index>(it) }

    /** A scenario and the ones it is built on, the most special one first. */
    inner class Scenario internal constructor(internal val chain: List<Index>) {
        val name: String get() = chain.first().scenario
        val session: Session get() = chain.first().session

        /** The socket scripts, in the order in which they are searched, with the folder each one is in. */
        val sockets: List<Pair<String, JsonObject>> get() = chain.flatMap { index -> index.sockets.map { index.scenario to it } }

        fun json(folder: String, file: String): JsonObject? = read("$folder/$file")?.let { RcJson.parseToJsonElement(it) as? JsonObject }
    }

    @Serializable
    internal data class Names(val aliases: Map<String, String> = emptyMap())

    @Serializable
    internal data class Index(
        val scenario: String,
        val extends: String? = null,
        val session: Session = Session(),
        val routes: List<Route> = emptyList(),
        val sockets: List<JsonObject> = emptyList(),
    )

    @Serializable
    data class Session(val signedIn: Boolean = false, val userRef: String? = null, val username: String? = null, val planSkipped: Boolean = false)

    @Serializable
    internal data class Route(
        val method: String,
        val path: String,
        val file: String,
        val query: Map<String, String> = emptyMap(),
        val body: JsonObject = JsonObject(emptyMap()),
        val then: List<String> = emptyList(),
        @Serializable(with = EchoList::class) val echo: List<Echo> = emptyList(),
        val kind: String? = null,
    ) {
        private val segments = path.trim('/').split('/')

        fun matches(method: String, path: List<String>, query: Map<String, String>, body: JsonObject?): Boolean =
            this.method == method && path.size == segments.size &&
                segments.zip(path).all { (own, given) -> if (own.startsWith("{")) given.isNotEmpty() else own == given } &&
                this.query.all { (name, value) -> if (value == "*") !query[name].isNullOrEmpty() else query[name] == value } &&
                this.body.all { (name, value) -> body?.get(name) == value }
    }

    @Serializable
    internal data class Echo(val op: String, val from: String = "", val into: String = "", val copy: List<String> = emptyList()) {
        /** Puts values of the [request] into the [answer]. */
        fun apply(answer: JsonElement, request: JsonObject?): JsonElement {
            val given = from.steps().fold(request as JsonElement?) { at, name -> (at as? JsonObject)?.get(name) }
            return answer.changeAt(into.steps()) { own ->
                when {
                    op == "merge" && own is JsonObject && given is JsonObject -> own.merge(given)
                    op == "each" && own is JsonArray && own.isNotEmpty() && given is JsonArray -> JsonArray(
                        given.mapIndexed { i, item ->
                            val copied = copy.mapNotNull { name -> (item as? JsonObject)?.get(name)?.let { name to it } }
                            JsonObject(own[i.coerceAtMost(own.lastIndex)] as JsonObject + copied)
                        },
                    )
                    else -> own
                }
            }
        }

        private fun String.steps() = if (isEmpty()) emptyList() else split('.')

        private fun JsonElement.changeAt(path: List<String>, change: (JsonElement) -> JsonElement): JsonElement {
            val name = path.firstOrNull() ?: return change(this)
            val own = this as? JsonObject ?: return this
            return JsonObject(own + (name to (own[name] ?: JsonNull).changeAt(path.drop(1), change)))
        }

        private fun JsonObject.merge(other: JsonObject): JsonObject = JsonObject(
            this + other.mapValues { (name, value) ->
                val own = this[name]
                if (own is JsonObject && value is JsonObject) own.merge(value) else value
            },
        )
    }

    /** One, or several that are applied one after the other. */
    internal object EchoList : JsonTransformingSerializer<List<Echo>>(ListSerializer(Echo.serializer())) {
        override fun transformDeserialize(element: JsonElement): JsonElement = element as? JsonArray ?: JsonArray(listOf(element))
    }

    /** One answer. [body] null: empty. */
    @Serializable
    internal data class Answer(
        val status: Int = 200,
        val headers: Map<String, String> = emptyMap(),
        val body: JsonElement = JsonNull,
        val events: List<Frame> = emptyList(),
        /** `close`, or `cut`: the connection breaks. */
        val end: String = "close",
    ) {
        val text: String
            get() = when (body) {
                is JsonNull -> ""
                is JsonPrimitive -> body.content
                else -> body.toString()
            }
    }

    @Serializable
    internal data class Frame(val afterMs: Long = 0, val id: String? = null, val event: String, val data: JsonElement) {
        val text: String get() = (id?.let { "id: $it\n" } ?: "") + "event: $event\ndata: $data\n\n"
    }

    internal companion object {
        const val FOLDER = "fixtures"
        const val LONGEST_CHAIN = 4
    }
}
