package tech.playchess.replaychess.core.realtime.transport

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/**
 * A text frame of the server: Engine.IO 4 with Socket.IO 5 inside (`03` section 3.3). One namespace, no binary data, WebSocket
 * only, so nine kinds of frames are the whole protocol.
 */
internal sealed interface SocketPacket {
    /** `0`: the first frame. The server pings every [pingInterval] and gives up on a side that is silent for [pingTimeout]. */
    data class Open(val pingInterval: Long, val pingTimeout: Long) : SocketPacket

    /** `1`: the server closes the transport. */
    data object Close : SocketPacket

    /** `2`: answer with [PONG] at once. */
    data object Ping : SocketPacket

    /** `40`: the handshake is accepted. */
    data object Connected : SocketPacket

    /** `44`: the handshake is refused. */
    data class Refused(val code: String) : SocketPacket

    /** `41`: the server ended this session. */
    data object Disconnected : SocketPacket

    /** `42`. A payload that is missing or not an object (`system:notice` can be null) is empty here. */
    data class Event(val name: String, val payload: JsonObject) : SocketPacket

    /** `43`. */
    data class Ack(val id: Int, val payload: JsonObject) : SocketPacket

    /** A frame that a newer server may send, or one that cannot be read. */
    data object Unknown : SocketPacket

    companion object {
        const val PONG = "3"
        const val DISCONNECT = "41"

        fun decode(frame: String): SocketPacket = try {
            when (frame.firstOrNull()) {
                '0' -> open(fieldsOf(frame.substring(1)))
                '1' -> Close
                '2' -> Ping
                '4' -> message(frame)
                else -> Unknown
            }
        } catch (_: SerializationException) {
            Unknown
        } catch (_: IllegalArgumentException) {
            Unknown
        }

        fun connect(auth: JsonObject): String = "40$auth"

        fun event(name: String, payload: JsonObject, ackId: Int): String = "42$ackId${JsonArray(listOf(JsonPrimitive(name), payload))}"

        private fun open(fields: JsonObject): SocketPacket {
            val interval = fields.number("pingInterval")
            val timeout = fields.number("pingTimeout")
            return if (interval == null || timeout == null) Unknown else Open(interval, timeout)
        }

        private fun message(frame: String): SocketPacket {
            if (frame.length < 2) return Unknown
            val digits = frame.drop(2).takeWhile { it in '0'..'9' }
            val body = frame.substring(2 + digits.length)
            return when (frame.getOrNull(1)) {
                '0' -> Connected
                '1' -> Disconnected
                '2' -> {
                    val list = itemsOf(body)
                    val name = (list.firstOrNull() as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: return Unknown
                    Event(name, list.getOrNull(1) as? JsonObject ?: EMPTY)
                }
                '3' -> Ack(digits.toInt(), itemsOf(body).firstOrNull() as? JsonObject ?: EMPTY)
                '4' -> {
                    val fields = fieldsOf(body)
                    Refused(fields.child("data")?.text("code") ?: fields.text("message").orEmpty())
                }
                else -> Unknown
            }
        }

        private fun itemsOf(body: String): List<JsonElement> = RcJson.parseToJsonElement(body) as? JsonArray ?: emptyList()

        private fun fieldsOf(body: String): JsonObject =
            if (body.isEmpty()) EMPTY else RcJson.parseToJsonElement(body) as? JsonObject ?: EMPTY

        private val EMPTY = JsonObject(emptyMap())
    }
}
