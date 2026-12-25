package tech.playchess.replaychess.core.realtime.wire

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.CommandResult

/** The codes of a refused command (`03` section 9). An open set: always handle one you do not know. */
object SocketErrorCode {
    const val UNAUTHORIZED = "unauthorized"
    const val UPGRADE_REQUIRED = "upgrade_required"
    const val NOT_MEMBER = "not_member"
    const val PAYWALL = "paywall"
    const val FORBIDDEN = "forbidden"
    const val NOT_FOUND = "not_found"
    const val PHASE = "phase"
    const val ENDED = "ended"
    const val NOT_YOUR_TURN = "not_your_turn"
    const val ILLEGAL = "illegal"
    const val PROMOTION_REQUIRED = "promotion_required"
    const val STALE_PLY = "stale_ply"
    const val NO_OFFER = "no_offer"
    const val DRAW_COOLDOWN = "draw_cooldown"
    const val NOT_ALLOWED = "not_allowed"
    const val EXPIRED = "expired"
    const val RATE_LIMITED = "rate_limited"
    const val DRAINING = "draining"
    const val INTERNAL = "internal"
    const val ALREADY_IN_GAME = "already_in_game"
    const val INVALID = "invalid"
    const val NOT_PARTICIPANT = "not_participant"
    const val MAINTENANCE = "maintenance"
}

/** The payload read as [T], or null when it has another shape. */
internal fun <T> JsonObject.decode(serializer: DeserializationStrategy<T>): T? =
    runCatching { RcJson.decodeFromJsonElement(serializer, this) }.getOrNull()

internal fun JsonObject.text(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

/** A JSON number, also one with a fraction: the web's own type is `number`. */
internal fun JsonObject.number(name: String): Long? =
    (this[name] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() }?.toLong()

internal fun JsonObject.flag(name: String): Boolean = (this[name] as? JsonPrimitive)?.contentOrNull == "true"

internal fun JsonObject.child(name: String): JsonObject? = this[name] as? JsonObject

internal fun json(vararg fields: Pair<String, Any?>): JsonObject = JsonObject(
    buildMap {
        for ((name, value) in fields) {
            if (value != null) put(name, value.toJson())
        }
    },
)

private fun Any.toJson(): JsonElement = when (this) {
    is JsonElement -> this
    is Boolean -> JsonPrimitive(this)
    is Number -> JsonPrimitive(this)
    is String -> JsonPrimitive(this)
    else -> error("$this has no JSON form")
}

/** A refused command, or one that got no answer: the game treats both as `internal`. */
internal val CommandResult.Failed.serverCode: String
    get() = if (code == CommandResult.NOT_CONNECTED || code == CommandResult.TIMEOUT) SocketErrorCode.INTERNAL else code

internal val CommandResult.Failed.gotNoAnswer: Boolean
    get() = code == CommandResult.NOT_CONNECTED || code == CommandResult.TIMEOUT
