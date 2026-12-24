package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** The leaves of [to] that differ from [from], in the same nesting: what a `PATCH` sends. */
internal fun changedLeaves(from: JsonObject, to: JsonObject): JsonObject = JsonObject(
    buildMap {
        to.forEach { (name, value) ->
            val before = from[name]
            if (value is JsonObject && before is JsonObject) {
                changedLeaves(before, value).takeIf { it.isNotEmpty() }?.let { put(name, it) }
            } else if (value != before) {
                put(name, value)
            }
        }
    },
)

internal fun JsonObject.withLeaves(patch: JsonObject): JsonObject = JsonObject(
    this + patch.mapValues { (name, value) ->
        val own = this[name]
        if (own is JsonObject && value is JsonObject) own.withLeaves(value) else value
    },
)

/** Without the leaves that have the same value in [sent]: a leaf that was changed again in between stays. */
internal fun JsonObject.withoutLeaves(sent: JsonObject): JsonObject = JsonObject(
    buildMap {
        this@withoutLeaves.forEach { (name, value) ->
            val other = sent[name]
            val rest: JsonElement? = when {
                value is JsonObject && other is JsonObject -> value.withoutLeaves(other).takeIf { it.isNotEmpty() }
                value == other -> null
                else -> value
            }
            if (rest != null) put(name, rest)
        }
    },
)
