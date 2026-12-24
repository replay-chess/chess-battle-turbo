package tech.playchess.replaychess.core.realtime.arena

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.Standings
import tech.playchess.replaychess.core.realtime.testing.RecordedCall
import tech.playchess.replaychess.core.realtime.testing.Vectors
import tech.playchess.replaychess.core.realtime.testing.isUndefined
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/** Every call that `arenaStore.test.ts` and `standings.test.ts` make gives the same answer here. */
class ArenaVectorTest {
    private val calls = Vectors.load("arena")

    private fun check(function: String, count: Int, compare: (RecordedCall) -> Unit) {
        val mine = calls.filter { it.function == function }
        assertEquals(function, count, mine.size)
        for (call in mine) {
            try {
                compare(call)
            } catch (e: Throwable) {
                throw AssertionError("$function, call ${call.index}: ${call.args}\n${e.message}", e)
            }
        }
    }

    @Test
    fun `the pairing card changes like on the web`() = check("reduceArena", 34) { call ->
        assertEquals(pairing(call.result.jsonObject), reducePairing(pairing(call.arg(0)), action(call.arg(1))))
    }

    @Test
    fun `the questions about a pairing have the same answers`() {
        check("needsReEmit", 7) { assertEquals(it.result.jsonPrimitive.boolean, pairing(it.arg(0)).needsNewSearch(viewer(it.args[1] as? JsonObject))) }
        check("shouldAutoNavigate", 5) {
            val context = it.arg(1)
            val visible = context.flag("visible") && context.flag("onArena")
            assertEquals(it.result.jsonPrimitive.boolean, pairing(it.arg(0)).opensNow(context.number("now")!!, visible))
        }
        check("matchedCountdownMs", 2) {
            assertEquals(it.result.jsonPrimitive.longOrNull, pairing(it.arg(0)).countdown(it.args[1].jsonPrimitive.longOrNull!!))
        }
    }

    @Test
    fun `the standings change like on the web`() = check("applyStandingsDelta", 110) { call ->
        val cache = call.args[0].takeUnless { it.isUndefined }?.jsonObject
        val delta = RcJson.decodeFromJsonElement(ArenaEvent.StandingsDelta.serializer(), call.arg(1))
        val result = call.result.jsonObject
        val expected = when (result.text("kind")) {
            "ignore" -> StandingsUpdate.Ignore
            "refetch" -> StandingsUpdate.Refetch(result.number("minVersion")!!.toInt())
            else -> StandingsUpdate.Apply(standings(result.child("next")!!)!!)
        }
        assertEquals(expected, cache?.let(::standings).after(delta))
    }

    @Test
    fun `the own place changes like on the web`() = check("shiftRank", 7) { call ->
        val rows = call.args[2].jsonArray.map { RcJson.decodeFromJsonElement(StandingRow.serializer(), it) }
        val rank = shiftRank(call.args[0].jsonPrimitive.longOrNull?.toInt(), call.args[1].jsonPrimitive.contentOrNull, rows)
        assertEquals(call.result.jsonPrimitive.longOrNull?.toInt(), rank)
    }

    /** The web keeps the pages of its cache; here the loaded rows are one list. Null: no page. */
    private fun standings(cache: JsonObject): Standings? {
        val pages = cache.getValue("pages").jsonArray.map { RcJson.decodeFromJsonElement(Standings.serializer(), it) }
        val first = pages.firstOrNull() ?: return null
        return Standings(first.version, first.total, pages.flatMap { it.rows })
    }

    private fun viewer(json: JsonObject?): ArenaViewer? = json?.let { RcJson.decodeFromJsonElement(ArenaViewer.serializer(), it) }

    private fun person(json: JsonObject?): Person? = json?.let { RcJson.decodeFromJsonElement(Person.serializer(), it) }

    private fun side(json: JsonObject): Side? = json.text("color")?.let(Side::ofWire)

    private fun pairing(json: JsonObject) = ArenaPairing(
        state = when (val state = json.text("state")) {
            "in_game" -> PairingState.InGame
            else -> PairingState.entries.single { it.name.equals(state, ignoreCase = true) }
        },
        since = json.number("since"),
        pending = json.flag("pending"),
        gameRef = json.text("gameRef"),
        color = side(json),
        opponent = person(json.child("opponent")),
        positionLabel = json.text("positionLabel"),
        opensAt = json.number("autoNavAt"),
        banner = json.text("banner")?.let(::end),
    )

    private fun end(key: String) = SearchEnd.entries.single { it.key == key }

    private fun action(json: JsonObject): PairingAction = with(json) {
        when (val type = text("type")) {
            "find" -> PairingAction.Find(number("now")!!)
            "find_ok" -> PairingAction.Found(number("since")!!, keepSince = get("keepSince") == JsonPrimitive(true))
            "find_failed" -> PairingAction.FindFailed
            "cancel" -> PairingAction.Cancel
            "paired" -> PairingAction.Paired(
                text("gameRef")!!, side(this)!!, person(child("opponent"))!!, text("positionLabel")!!, number("receivedAt")!!,
            )
            "search_ended" -> PairingAction.SearchEnded(end(text("reason")!!))
            "in_game" -> PairingAction.InGame(text("gameRef")!!, reported = text("source") == "server")
            "game_ended" -> PairingAction.GameEnded
            "watch_sync" -> PairingAction.Watched(viewer(get("me")?.takeUnless { it is JsonNull }?.jsonObject))
            "dismiss_banner" -> PairingAction.DismissBanner
            else -> error("unknown action $type")
        }
    }
}
