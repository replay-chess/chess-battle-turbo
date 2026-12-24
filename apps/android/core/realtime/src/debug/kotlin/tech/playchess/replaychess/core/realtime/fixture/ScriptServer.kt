package tech.playchess.replaychess.core.realtime.fixture

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.realtime.fixture.SocketScript.Command
import tech.playchess.replaychess.core.realtime.transport.SocketTransport
import tech.playchess.replaychess.core.realtime.wire.json

/**
 * Plays the socket server from [scripts], frame by frame, so that the rest of the app does the same as with the real one.
 *
 * @param named only this script is played; one that waits for nobody starts by itself
 * @param scope runs one task at a time
 */
internal class ScriptServer(
    scripts: List<SocketScript>,
    named: String?,
    private val clock: FixtureClock,
    private val scope: CoroutineScope,
    private val log: (String) -> Unit = { Log.w("ReplayChess", it) },
) : SocketTransport {
    private val candidates = if (named == null) scripts else scripts.filter { it.name == named }
    private val first = requireNotNull(candidates.firstOrNull()) { "No socket script \"$named\" in this scenario" }
    private val byItself = candidates.firstOrNull { it.startsByItself }?.takeIf { named != null }

    override fun open(listener: SocketTransport.Listener): SocketTransport.Link = Link(listener)

    private inner class Link(private val listener: SocketTransport.Listener) : SocketTransport.Link {
        private var isClosed = false
        private var run: Run? = null
        private val pings = scope.launch {
            say("""0{"sid":"fixture","upgrades":[],"pingInterval":$PING_INTERVAL,"pingTimeout":$PING_TIMEOUT}""")
            while (true) {
                delay(PING_INTERVAL)
                say("2")
            }
        }

        override fun send(frame: String) {
            scope.launch { if (!isClosed) onFrame(frame) }
        }

        override fun close() {
            scope.launch {
                isClosed = true
                pings.cancel()
                run?.stop()
            }
        }

        private fun say(frame: String) {
            if (!isClosed) listener.onFrame(frame)
        }

        fun emit(name: String, payload: JsonObject) = say("42${JsonArray(listOf(JsonPrimitive(name), payload))}")

        fun answer(command: Command, payload: JsonObject) = say("43${command.ackId}[$payload]")

        private fun onFrame(frame: String) {
            if (frame.startsWith("40")) {
                say("""40{"sid":"fixture"}""")
                emit("session:hello", first.helloAt(clock.nowMillis()))
                if (byItself != null) start(byItself, after = OPEN_SCREEN)
            } else if (frame.startsWith("42")) {
                val id = frame.drop(2).takeWhile(Char::isDigit)
                val (name, payload) = RcJson.parseToJsonElement(frame.drop(2 + id.length)).jsonArray
                onCommand(Command(name.jsonPrimitive.content, payload.jsonObject, id))
            }
        }

        private fun onCommand(command: Command) {
            val current = run
            if (current != null && current.goesOnWith(command)) return
            val next = candidates.firstOrNull { !it.startsByItself && it.steps.first().fits(command) }
            val constant = (current?.script ?: first).constantAnswer(command, clock.nowMillis())
            when {
                // The line above a tournament game watches the arena as well. The story goes on.
                next != null && next === current?.script && command.name == WATCH && !current.isOver ->
                    answer(command, next.steps.first { it.`do` == "ack" }.payloadAt(clock.nowMillis(), command))
                next != null -> start(next).goesOnWith(command)
                constant != null -> answer(command, constant)
                else -> {
                    log("No fixture: socket ${command.name} ${command.payload}")
                    answer(command, json("ok" to false, "code" to "internal", "message" to "Not in the script"))
                }
            }
        }

        private fun start(script: SocketScript, after: Long = 0): Run {
            run?.stop()
            if (script.hasEvents) clock.run()
            return Run(script, this).also {
                run = it
                if (script.startsByItself) it.play(after)
            }
        }
    }

    /** One script from its first step on. */
    private inner class Run(val script: SocketScript, private val link: Link) {
        private var next = 0
        private var answering: Command? = null
        private var playing: Job? = null
        val isOver: Boolean get() = next >= script.steps.size

        /** True when the script waits for this command. */
        fun goesOnWith(command: Command): Boolean {
            if (script.steps.getOrNull(next)?.fits(command) != true) return false
            next++
            answering = command
            play()
            return true
        }

        /** Until the script waits for the app again. */
        fun play(after: Long = 0) {
            playing = scope.launch {
                delay(after)
                while (true) {
                    val step = script.steps.getOrNull(next)?.takeUnless { it.`do` == "wait" } ?: break
                    delay(step.afterMs)
                    next++
                    val payload = step.payloadAt(clock.nowMillis(), answering)
                    if (step.`do` == "ack") answering?.let { link.answer(it, payload) } else link.emit(step.event, payload)
                }
            }
        }

        fun stop() {
            playing?.cancel()
        }
    }

    private companion object {
        const val PING_INTERVAL = 10_000L
        const val PING_TIMEOUT = 8_000L
        const val WATCH = "tournament:watch"

        /** Time for the screen to open before a script starts by itself. */
        const val OPEN_SCREEN = 2_000L
    }
}
