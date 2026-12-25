package tech.playchess.replaychess.core.realtime.testing

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.realtime.transport.SocketTransport
import tech.playchess.replaychess.core.realtime.wire.json

/** The socket server as one test wants it. It speaks real frames, so the tests also cover what goes over the wire. */
internal class FakeServer(private val serverNow: () -> Long) : SocketTransport {
    /** Every connection that was ever opened. The last one is the current one. */
    val links = mutableListOf<Link>()
    val link: Link get() = links.last()

    /** False: a connection attempt fails. */
    var isReachable = true

    /** True: the connection opens, but nothing is ever said. */
    var isSilent = false

    /** What a handshake is answered with instead of success, such as `unauthorized`. */
    var refusal: String? = null
    var bootId = "boot1"
    var useq = 0L

    /** The answer to a command. Null: none. The default takes everything. */
    var answer: (name: String, payload: JsonObject) -> JsonObject? = { _, _ -> json("ok" to true) }

    /** Every command of every connection, in order. */
    val commands = mutableListOf<Command>()

    data class Command(val name: String, val payload: JsonObject, val id: String)

    fun commandsNamed(name: String): List<JsonObject> = commands.filter { it.name == name }.map { it.payload }

    override fun open(listener: SocketTransport.Listener): SocketTransport.Link {
        val link = Link(listener)
        links += link
        if (isSilent) return link
        if (isReachable) link.say("""0{"sid":"e","upgrades":[],"pingInterval":10000,"pingTimeout":8000,"maxPayload":100000}""") else link.drop()
        return link
    }

    fun emit(name: String, payload: JsonElement) = link.say("42" + JsonArray(listOf(JsonPrimitive(name), payload)))

    /** Answers the last command with this name, for tests that let it wait. */
    fun reply(name: String, payload: JsonObject) = link.say("43${commands.last { it.name == name }.id}[$payload]")

    fun ping() = link.say("2")

    inner class Link(private val listener: SocketTransport.Listener) : SocketTransport.Link {
        /** What the app sent, without the commands. */
        val frames = mutableListOf<String>()
        var auth: JsonObject? = null
            private set
        var isClosed = false
            private set

        fun say(frame: String) {
            if (!isClosed) listener.onFrame(frame)
        }

        fun drop() {
            isClosed = true
            listener.onClosed()
        }

        override fun send(frame: String) {
            check(!isClosed) { "sent after the end: $frame" }
            if (frame.startsWith("42")) return onCommand(frame)
            frames += frame
            if (!frame.startsWith("40")) return
            auth = RcJson.parseToJsonElement(frame.drop(2)).jsonObject
            val code = refusal
            if (code != null) return say("""44{"message":"$code","data":{"code":"$code"}}""")
            say("""40{"sid":"s"}""")
            say("42" + JsonArray(listOf(JsonPrimitive("session:hello"), json("bootId" to bootId, "useq" to useq, "serverNow" to serverNow()))))
        }

        private fun onCommand(frame: String) {
            val id = frame.drop(2).takeWhile(Char::isDigit)
            val (name, payload) = RcJson.parseToJsonElement(frame.drop(2 + id.length)).jsonArray
            val command = Command(name.jsonPrimitive.content, payload.jsonObject, id)
            commands += command
            answer(command.name, command.payload)?.let { say("43$id[$it]") }
        }

        override fun close() {
            isClosed = true
        }
    }
}
