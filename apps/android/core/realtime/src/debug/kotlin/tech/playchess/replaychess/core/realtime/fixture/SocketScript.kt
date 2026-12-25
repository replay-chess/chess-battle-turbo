package tech.playchess.replaychess.core.realtime.fixture

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.longOrNull
import tech.playchess.replaychess.core.data.fixture.FixtureFiles
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.realtime.wire.text

/** One story of the socket server. The rules are in `packages/native-fixtures/README.md`, section 6. */
@Serializable
internal data class SocketScript(
    val name: String,
    /** `command`: starts when the first command fits. `name`: starts by itself when its name is given at launch. */
    val start: String,
    val hello: JsonObject,
    val always: Map<String, JsonObject> = emptyMap(),
    val steps: List<Step>,
) {
    /** [t]: planned time since the start of the script. [afterMs]: time since the step before. */
    @Serializable
    data class Step(
        /** `wait`, `ack` or `emit`. */
        val `do`: String,
        val t: Long = 0,
        val afterMs: Long = 0,
        val command: String = "",
        val event: String = "",
        val payload: JsonObject = JsonObject(emptyMap()),
    ) {
        /** Other fields of the command do not matter. */
        fun fits(sent: Command): Boolean = `do` == "wait" && command == sent.name && payload.all { (name, value) -> sent.payload[name] == value }

        /** The payload for the app: fields of the command it answers, and moments counted from [now]. */
        fun payloadAt(now: Long, answered: Command?): JsonObject = payload.filled(now, now - (PLANNED_START + t), answered)
    }

    /** What the app sent. */
    class Command(val name: String, val payload: JsonObject, val ackId: String)

    fun helloAt(now: Long): JsonObject = hello.filled(now, now - PLANNED_START, null)

    /** The answer to a command that is no part of the story. */
    fun constantAnswer(command: Command, now: Long): JsonObject? = always[command.name]?.filled(now, 0, command)

    val startsByItself: Boolean get() = start == "name"

    /** Nothing happens in a script for a picture. */
    val hasEvents: Boolean get() = steps.any { it.`do` == "emit" }

    companion object {
        /** 2026-12-24T18:30:00Z. */
        private const val PLANNED_START = 1_798_137_000_000L
        private const val FIRST_MOMENT = 1_000_000_000_000L

        /** The scripts of a scenario in the order in which they are searched. A name that was already seen is skipped. */
        fun of(scenario: FixtureFiles.Scenario): List<SocketScript> = scenario.sockets.distinctBy { (_, entry) -> entry.text("name") }
            .map { (folder, entry) ->
                val file = checkNotNull(scenario.json(folder, entry.text("file").orEmpty())) { "No script $folder/${entry.text("file")}" }
                RcJson.decodeFromJsonElement<SocketScript>(file)
            }

        private fun JsonObject.filled(now: Long, delay: Long, command: Command?): JsonObject =
            JsonObject(mapValues { (_, value) -> value.filled(now, delay, command) })

        private fun JsonElement.filled(now: Long, delay: Long, command: Command?): JsonElement = when (this) {
            is JsonObject -> filled(now, delay, command)
            is JsonArray -> JsonArray(map { it.filled(now, delay, command) })
            is JsonPrimitive -> when {
                isString && content == "\$now" -> JsonPrimitive(now)
                isString && content.startsWith("$") -> command?.payload?.get(content.drop(1)) ?: JsonNull
                !isString && (longOrNull ?: 0) >= FIRST_MOMENT -> JsonPrimitive(content.toLong() + delay)
                else -> this
            }
        }
    }
}
