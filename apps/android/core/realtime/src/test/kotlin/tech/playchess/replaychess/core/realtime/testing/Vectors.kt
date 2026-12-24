package tech.playchess.replaychess.core.realtime.testing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.util.zip.GZIPInputStream

/** One call that the web's own unit tests made, with what the web answered (`vectors/record.mjs`). */
class RecordedCall(val index: Int, val function: String, val args: List<JsonElement>, val result: JsonElement) {
    fun arg(index: Int): JsonObject = args[index].jsonObject
}

object Vectors {
    /** `game`, `queue` or `arena`. */
    fun load(name: String): List<RecordedCall> {
        val stream = checkNotNull(Vectors::class.java.getResourceAsStream("/vectors/$name.json.gz")) { "no vectors $name" }
        val file = Json.parseToJsonElement(GZIPInputStream(stream).use { it.readBytes().decodeToString() }).jsonObject
        val values = file.getValue("values").jsonArray
        return file.getValue("calls").jsonArray.mapIndexed { index, call ->
            val (function, args, result) = listOf("fn", "args", "result").map { call.jsonObject.getValue(it) }
            RecordedCall(
                index,
                function.jsonPrimitive.content,
                args.jsonArray.map { values[it.jsonPrimitive.int] },
                values[result.jsonPrimitive.int],
            )
        }
    }
}

/** Files of the repository. */
object Repo {
    private val root = File(checkNotNull(System.getProperty("rc.repo")) { "the build sets rc.repo" })

    fun file(path: String): File = root.resolve(path)

    fun json(path: String): JsonObject = Json.parseToJsonElement(file(path).readText()).jsonObject
}

/** JSON without keys that hold null and with arrays kept: what is left must be equal on both sides. */
fun JsonElement.withoutNulls(): JsonElement = when (this) {
    is JsonObject -> JsonObject(filterValues { it.toString() != "null" }.mapValues { it.value.withoutNulls() })
    is JsonArray -> JsonArray(map { it.withoutNulls() })
    is JsonPrimitive -> this
}

/** The vectors write a missing argument as "@undefined". */
val JsonElement?.isUndefined: Boolean
    get() = this == null || (this is JsonPrimitive && isString && content == "@undefined")
