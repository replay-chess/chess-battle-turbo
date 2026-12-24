package tech.playchess.replaychess.core.realtime.game

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.RecordedCall
import tech.playchess.replaychess.core.realtime.testing.Vectors
import tech.playchess.replaychess.core.realtime.testing.isUndefined
import tech.playchess.replaychess.core.realtime.testing.withoutNulls
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/** Every call that the web's tests make on its reducer and its view state gives the same answer here. */
class GameReducerVectorTest {
    private val calls = Vectors.load("game")

    private fun check(function: String, atLeast: Int, compare: (RecordedCall) -> Boolean) {
        val mine = calls.filter { it.function == function }
        val checked = mine.count { call ->
            try {
                compare(call)
            } catch (e: Throwable) {
                throw AssertionError("$function, call ${call.index}: ${call.args.last()}\n${e.message}", e)
            }
        }
        println("$function: $checked of ${mine.size} recorded calls compared")
        assertTrue("$checked calls", checked >= atLeast)
    }

    @Test
    fun `the reducer answers like the web`() = check("reduceClient", atLeast = 700) { call ->
        val game = clientGame(call.arg(0))
        val action = action(call.arg(1), game)
        val expected = call.result.jsonObject
        if (action == null) {
            // An event that does not say what it is about: the web applied it, we ignore it.
            return@check false
        }
        val step = reduceGame(game, action)
        assertEquals(clientGame(expected.child("store")!!), step.game)
        val effects = expected.getValue("out").jsonArray.map { effect(it.jsonObject, game.state.ref) }
        assertEquals(effects, step.effects.map(::effect))
        true
    }

    @Test
    fun `a new game starts like on the web`() = check("createClientGame", atLeast = 84) { call ->
        val options = call.args.getOrNull(1)?.takeUnless { it.isUndefined }?.jsonObject
        val game = ClientGame.open(
            state = gameState(call.args[0]),
            joined = options?.flag("joined") == true,
            connection = options?.text("conn")?.let(::status) ?: RealtimeStatus.Connecting,
            now = options?.number("now") ?: 0,
            bot = options?.flag("bot") == true,
            acceptedRematch = options?.flag("acceptedRematch") == true,
        )
        assertEquals(clientGame(call.result.jsonObject), game)
        true
    }

    @Test
    fun `the view state is the web's`() = check("deriveViewState", atLeast = 130) { call ->
        // "The game goes on in another tab" does not exist on a phone.
        if (call.arg(0).child("bot")?.flag("otherTab") == true) return@check false
        val view = clientGame(call.arg(0)).viewState(call.args[1].jsonPrimitive.double.toLong())
        assertEquals(viewState(call.result.jsonObject), view)
        true
    }

    /** A field that the model does not know would make the comparisons above blind. */
    @Test
    fun `a game state keeps every field of the wire`() {
        val states = calls.filter { it.function == "reduceClient" }.map { it.arg(0).child("state")!! }.distinct()
        assertTrue(states.size > 100)
        for (state in states) {
            val back = RcJson.encodeToJsonElement(GameSnapshot.serializer(), gameState(state))
            assertEquals(state.withoutNulls(), back.keysOf(state.withoutNulls()))
        }
    }

    /** Without the defaults that we write and the wire leaves out. */
    private fun JsonElement.keysOf(sent: JsonElement): JsonElement = if (this is JsonObject && sent is JsonObject) {
        JsonObject(filterKeys { it in sent }.mapValues { (key, value) -> value.keysOf(sent.getValue(key)) })
    } else {
        this
    }
}
