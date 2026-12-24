package tech.playchess.replaychess.core.chess

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.io.File
import java.security.MessageDigest

/** The files of the repository that the web's own tests use, and the golden vectors made from the web's code. */
object Fixtures {
    private val repo = File(checkNotNull(System.getProperty("rc.repo")) { "run the tests with Gradle" })

    val vectors: JsonObject by lazy { json("docs/native/analysis/04-chess-vectors.json").jsonObject }

    fun file(path: String): File = File(repo, path)

    fun text(path: String): String = file(path).readText()

    fun json(path: String): JsonElement = Json.parseToJsonElement(text(path))

    fun fixture(path: String): JsonElement = json("packages/chess-fixtures/$path")

    /** The rows of the opening catalogue: ECO code, name, PGN. */
    val openings: List<Triple<String, String, String>> by lazy {
        "abcde".flatMap { text("apps/web/public/openings/$it.tsv").trim().lines().drop(1) }
            .map { row -> row.split('\t').map(String::trim).let { Triple(it[0], it[1], it[2]) } }
    }
}

/** What the web's own code answered (`golden/make-golden.mts` and `golden/make-fixtures.mts`). */
object Golden {
    fun json(name: String): JsonElement =
        Json.parseToJsonElement(checkNotNull(javaClass.getResource("/golden/$name")) { name }.readText())

    /** The long answers are stored as this hash of their lines. */
    fun hash(lines: List<String>): String =
        MessageDigest.getInstance("SHA-256").digest(lines.joinToString("\n").toByteArray()).joinToString("") { "%02x".format(it) }
}

fun JsonObject.child(name: String): JsonObject = getValue(name).jsonObject

fun JsonObject.array(name: String): JsonArray = getValue(name).jsonArray

fun JsonObject.objects(name: String): List<JsonObject> = array(name).map { it.jsonObject }

fun JsonObject.string(name: String): String = getValue(name).jsonPrimitive.content

fun JsonObject.stringOrNull(name: String): String? = (get(name) as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

fun JsonObject.strings(name: String): List<String> = array(name).map { it.jsonPrimitive.content }

fun JsonObject.int(name: String): Int = getValue(name).jsonPrimitive.int

fun JsonObject.long(name: String): Long = getValue(name).jsonPrimitive.long

fun JsonObject.double(name: String): Double = getValue(name).jsonPrimitive.double

fun JsonObject.childOrNull(name: String): JsonObject? = get(name) as? JsonObject

fun JsonObject.intOrNull(name: String): Int? = stringOrNull(name)?.toInt()

fun JsonObject.boolean(name: String): Boolean = getValue(name).jsonPrimitive.boolean
