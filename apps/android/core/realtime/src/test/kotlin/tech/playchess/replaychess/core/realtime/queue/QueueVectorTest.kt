package tech.playchess.replaychess.core.realtime.queue

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.model.ChallengePosition
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.wireKeyOf
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.realtime.testing.RecordedCall
import tech.playchess.replaychess.core.realtime.testing.Vectors
import tech.playchess.replaychess.core.realtime.testing.isUndefined
import tech.playchess.replaychess.core.realtime.testing.withoutNulls
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import kotlin.random.Random

/** Every call that `queue-machine.test.ts` makes gives the same answer here. */
class QueueVectorTest {
    private val calls = Vectors.load("queue")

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

    private fun checkText(function: String, count: Int, text: (RecordedCall) -> String) =
        check(function, count) { assertEquals(it.result.jsonPrimitive.content.asOnAPhone(), text(it)) }

    /** The two sentences about a browser tab. */
    private fun String.asOnAPhone() = replace("in Another Tab", "on Another Device")

    @Test
    fun `the reducer answers like the web`() = check("queueReducer", 68) { call ->
        assertEquals(model(call.result.jsonObject), reduceQueue(model(call.arg(0)), event(call.arg(1))).withoutAnswerTime())
    }

    @Test
    fun `a new search starts like on the web`() = check("initialModel", 1) { assertEquals(model(it.result.jsonObject), QueueModel()) }

    @Test
    fun `the labels are those of the web`() {
        checkText("tcLine", 3) { QueueCopy.clockLine(clockOf(it.args[0]), rated = it.args.getOrNull(1).let { rated -> rated.isUndefined || rated == JsonPrimitive(true) }) }
        checkText("clockText", 6) { QueueCopy.clockText(it.args[0].jsonPrimitive.longOrNull!!) }
        checkText("presetClock", 2) { QueueCopy.startClock(clockOf(it.args[0])) }
        checkText("rangeText", 2) { QueueCopy.range(RcJson.decodeFromJsonElement(QueueRange.serializer(), it.args[0])) }
        checkText("positionShort", 3) { QueueCopy.position(positionOf(it.args[0])) }
        checkText("positionDetail", 1) { QueueCopy.positionDetail(positionOf(it.args[0])!!) }
        checkText("boardLabel", 2) { QueueCopy.boardLabel(positionOf(it.args[0]), waiting = it.args[1] == JsonPrimitive(true)) }
        checkText("colorWish", 2) { QueueCopy.colorWish(wireKeyOf<ColorChoice>(it.args[0].jsonPrimitive.content)!!) }
        checkText("errorTitle", 4) { QueueCopy.errorTitle(error(it.args[0])) }
        checkText("timeRow", 2) { QueueCopy.timeRow(model(it.arg(0)), QueueSearch(clockOf(it.args[1]))) }
        checkText("announcement", 7) { QueueCopy.announcement(model(it.arg(0)), QueueSearch(clockOf(it.args[1]))) }
    }

    @Test
    fun `the times are those of the web`() {
        check("elapsedMs", 1) { assertEquals(it.long(), join(it.arg(0)).elapsed(it.args[1].jsonPrimitive.longOrNull!!)) }
        check("matchRemainingMs", 4) { assertEquals(it.long(), match(it.arg(0)).remaining(it.args[1].jsonPrimitive.longOrNull!!)) }
        check("countdownTotalMs", 1) { assertEquals(it.long(), match(it.arg(0)).total) }
    }

    @Test
    fun `the bot after a timeout is that of the web`() = check("fallbackTarget", 13) { call ->
        val input = call.arg(0)
        val params = input.child("params")!!
        val search = QueueSearch(
            clockOf(params["tc"]!!),
            wireKeyOf<OnlineStart>(params.text("pos"))!!,
            wireKeyOf<ColorChoice>(params.text("color"))!!,
        )
        val body = RcJson.encodeToJsonElement(
            NewGame.serializer(),
            search.botGame(input.number("rating")!!.toInt(), input.text("legendSlug"), Random(1)),
        ).jsonObject
        val expected = call.result.jsonObject.child("body")!!
        if (search.color == ColorChoice.Random) {
            assertTrue(body.text("color") in setOf(NewGameColor.White.key, NewGameColor.Black.key))
            assertEquals(JsonObject(expected - "color").withoutNulls(), JsonObject(body - "color").withoutNulls())
        } else {
            assertEquals(expected.withoutNulls(), body.withoutNulls())
        }
    }

    private fun RecordedCall.long(): Long = result.jsonPrimitive.longOrNull!!

    private fun clockOf(json: JsonElement): ClockPreset = ClockPreset.parse(json.jsonPrimitive.content)!!

    private fun positionOf(json: JsonElement): ChallengePosition? =
        if (json is JsonNull) null else RcJson.decodeFromJsonElement(ChallengePosition.serializer(), json)

    private fun JsonObject.long(name: String): Long = number(name)!!

    private fun JsonObject.present(name: String): JsonObject? = get(name)?.takeUnless { it is JsonNull || it.isUndefined }?.jsonObject

    private fun join(json: JsonObject) = QueueModel.Join(
        // The web keeps the offset instead of the time of the answer.
        RcJson.decodeFromJsonElement(QueueTicket.serializer(), JsonObject(json + ("serverNow" to JsonPrimitive(0)))),
        offset = json.long("offsetMs"),
        answeredIn = json.number("ackMs") ?: 0,
    )

    private fun match(json: JsonObject) = QueueModel.Match(
        RcJson.decodeFromJsonElement(QueueMatch.serializer(), json),
        offset = json.long("offsetMs"),
        receivedAt = json.long("receivedAt"),
    )

    private fun model(json: JsonObject): QueueModel = QueueModel(
        state = state(json.text("state")!!),
        join = json.present("join")?.let(::join),
        since = json.number("since"),
        widened = json.present("widened")?.let { QueueModel.Widened(range(it), it.flag("merged")) },
        held = json.present("held")?.let { QueueModel.Held(it.long("until"), it.number("seconds")?.toInt()) },
        match = json.present("match")?.let(::match),
        error = json.present("error")?.let(::error),
        searchedMillis = json.number("searchedMs"),
        restarting = json.flag("restarting"),
        attempt = json.long("attempt").toInt(),
        cancelledFrom = json.text("cancelledFrom")?.let(::state),
    )

    private fun QueueModel.withoutAnswerTime() = copy(join = join?.let { it.copy(ticket = it.ticket.copy(serverNow = 0)) })

    private fun range(json: JsonObject): QueueRange = RcJson.decodeFromJsonElement(QueueRange.serializer(), json.child("range")!!)

    private fun state(key: String) = QueueState.entries.single { it.name.equals(key, ignoreCase = true) }

    private fun error(json: JsonElement): QueueError = with(json.jsonObject) {
        QueueError(
            kind = QueueErrorKind.entries.single { it.name.equals(text("kind")!!.replace("_", ""), ignoreCase = true) },
            code = QueueErrorCode.entries.single { it.key == text("code") },
            gameRef = text("gameRef"),
            retryAt = number("retryAt"),
            detail = text("detail"),
        )
    }

    private fun event(json: JsonObject): QueueEvent = with(json) {
        when (val type = text("type")) {
            "ack_ok" -> QueueEvent.Joined(RcJson.decodeFromJsonElement(QueueTicket.serializer(), child("ack")!!), long("clientNow"), long("sentAt"))
            "ack_error" -> QueueEvent.Refused(text("code")!!, long("clientNow"), number("retryAfterMs"), text("gameRef"))
            "ack_timeout" -> QueueEvent.NoAnswer
            "connect_failed" -> QueueEvent.NoConnection
            "status" -> QueueEvent.RangeWidened(range(this), flag("merged"))
            "held" -> QueueEvent.HeldBack(long("until"), number("clientNow"))
            "matched" -> QueueEvent.Paired(RcJson.decodeFromJsonElement(QueueMatch.serializer(), child("event")!!), long("clientNow"))
            "timeout" -> QueueEvent.NobodyFound(long("searchedMs"))
            "moved" -> QueueEvent.MovedAway
            "restarting" -> QueueEvent.ServerRestarts
            "creation_failed" -> QueueEvent.NoGame
            "cancel" -> QueueEvent.Cancel
            "offline" -> QueueEvent.WentOffline
            "online" -> QueueEvent.CameOnline
            "retry" -> QueueEvent.Retry
            "bot_start" -> QueueEvent.PlayBot
            "bot_failed" -> QueueEvent.BotFailed(get("detail")?.takeUnless { it.isUndefined }?.jsonPrimitive?.contentOrNull, number("retryAt"))
            else -> error("unknown event $type")
        }
    }
}
