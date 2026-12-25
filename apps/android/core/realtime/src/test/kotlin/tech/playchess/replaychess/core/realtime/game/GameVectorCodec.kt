package tech.playchess.replaychess.core.realtime.game

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.RematchOffer
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.isUndefined
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.text

// Reads the web's `ClientGame`, `ClientAction`, `Out` and `ViewState` into ours.

private fun JsonObject.value(name: String): JsonElement? = this[name]?.takeUnless { it is JsonNull || it.isUndefined }

private fun JsonObject.long(name: String): Long? = value(name)?.jsonPrimitive?.long

private fun JsonObject.int(name: String): Int? = value(name)?.jsonPrimitive?.int

private fun JsonObject.obj(name: String): JsonObject? = value(name)?.jsonObject

private fun JsonObject.bool(name: String): Boolean = value(name)?.jsonPrimitive?.booleanOrNull ?: false

fun gameState(json: JsonElement): GameSnapshot = RcJson.decodeFromJsonElement(GameSnapshot.serializer(), json)

private val statuses = mapOf(
    "idle" to RealtimeStatus.Idle,
    "connecting" to RealtimeStatus.Connecting,
    "live" to RealtimeStatus.Live,
    "reconnecting" to RealtimeStatus.Reconnecting,
    "offline" to RealtimeStatus.Offline,
    "unauthorized" to RealtimeStatus.Unauthorized,
    "upgrade_required" to RealtimeStatus.UpgradeRequired,
)

fun status(key: String): RealtimeStatus = statuses.getValue(key)

private fun squares(json: JsonObject) = SquarePair(json.text("from")!!, json.text("to")!!)

private fun queued(json: JsonObject) =
    QueuedMove(json.text("clientMoveId")!!, json.text("uci")!!, json.int("ply")!!, json.text("san")!!)

private fun params(json: JsonObject?): GameToast.Params = if (json == null) {
    GameToast.Params.None
} else {
    val known = setOf("text", "reason", "uci", "san", "code", "canOfferAtPly", "graceEndsAt", "color")
    check(json.keys.all { it in known }) { "unknown toast values ${json.keys - known}" }
    GameToast.Params(
        text = json.text("text"),
        reason = json.text("reason"),
        uci = json.text("uci"),
        san = json.text("san"),
        code = json.text("code"),
        canOfferAtPly = json.int("canOfferAtPly"),
        graceEndsAt = json.long("graceEndsAt"),
        side = Side.ofWire(json.text("color")),
    )
}

private fun toastCode(key: String) = GameToastCode.entries.single { it.key == key }

fun toast(json: JsonObject): GameToast {
    val toast = GameToast(toastCode(json.text("code")!!), json.long("at")!!, params(json.obj("params")))
    check(toast.kind.name.lowercase() == json.text("kind")) { "kind of $json" }
    return toast
}

private fun bot(json: JsonObject, base: BotGameView = BotGameView()): BotGameView = base.copy(
    thinking = json["thinking"]?.jsonPrimitive?.boolean ?: base.thinking,
    hint = if ("hint" in json) {
        json.obj("hint")?.let { BotGameView.Hint(it.int("level")!!, it.text("text")!!, it.obj("arrow")?.let(::squares)) }
    } else {
        base.hint
    },
    engineError = json["engineError"]?.jsonPrimitive?.boolean ?: base.engineError,
)

private fun <T> JsonObject.previous(name: String, read: (JsonElement) -> T): ClientGame.Optimistic.Previous<T>? =
    obj(name)?.let { ClientGame.Optimistic.Previous(it.value("prev")?.let(read)) }

fun clientGame(json: JsonObject): ClientGame {
    val optimistic = json.getValue("optimistic").jsonObject
    val draw = { it: JsonElement -> RcJson.decodeFromJsonElement(DrawOffer.serializer(), it) }
    val rematch = { it: JsonElement -> RcJson.decodeFromJsonElement(RematchOffer.serializer(), it) }
    return ClientGame(
        state = gameState(json.getValue("state")),
        joined = json.bool("joined"),
        connection = status(json.text("conn")!!),
        disconnectedAt = json.long("disconnectedAt"),
        lastServerMessageAt = json.long("lastServerMessageAt")!!,
        restartingAt = json.obj("restarting")?.long("restartAt"),
        pending = json.obj("pending")?.let(::queued),
        outbox = json.obj("outbox")?.let(::queued),
        premove = json.obj("premove")?.let { Premove(it.text("uci")!!, it.text("from")!!, it.text("to")!!) },
        needsSync = json.bool("needsSync"),
        syncFailures = json.int("syncFailures")!!,
        serverError = json.bool("serverError"),
        view = json.int("view"),
        flashBackToLive = json.bool("flashBackToLive"),
        selected = json.text("selected"),
        promotion = json.obj("promotion")?.let(::squares),
        promotionCancelled = json.obj("promotionCancelled")?.text("square"),
        resignOpen = json.bool("resignOpen"),
        toast = json.obj("toast")?.let(::toast),
        sawEnd = json.bool("sawEnd"),
        alreadyEnded = json.bool("alreadyEnded"),
        rematchStarted = json.obj("rematchStarted")?.text("newRef"),
        acceptedRematch = json.bool("acceptedRematch"),
        rematchClosed = json.bool("rematchClosed"),
        optimistic = ClientGame.Optimistic(
            draw = optimistic.previous("draw", draw),
            drawAnswer = optimistic.previous("drawAnswer", draw),
            rematch = optimistic.previous("rematch", rematch),
            rematchAnswer = optimistic.previous("rematchAnswer", rematch),
            ready = optimistic.bool("ready"),
        ),
        animate = json.bool("animate"),
        bot = json.obj("bot")?.let { bot(it) },
    )
}

fun ack(json: JsonObject): CommandResult =
    if (json.flag("ok")) CommandResult.Ok(json) else CommandResult.Failed(json.text("code")!!, json)

/** Null when the action is something this app has no use for. */
fun action(json: JsonObject, game: ClientGame): GameAction? {
    val now = json.long("now") ?: 0
    return when (val type = json.text("type")) {
        "replace" -> GameAction.Replace(
            gameState(json.getValue("state")),
            GameAction.Reason.entries.single { it.name.lowercase() == json.text("reason") },
            now,
        )
        "event" -> json.obj("event")!!.let { event ->
            GameEvent.decode(event.text("name")!!, event.obj("payload") ?: JsonObject(emptyMap()))?.let { GameAction.Event(it, now) }
        }
        "move" -> GameAction.Move(json.text("uci")!!, json.text("clientMoveId")!!, now, json.long("serverNow")!!)
        "moveAck" -> GameAction.MoveAck(json.text("clientMoveId")!!, ack(json.obj("ack")!!), now)
        "moveTimeout" -> GameAction.MoveTimeout(json.text("clientMoveId")!!)
        "illegal" -> GameAction.Illegal(json.text("from")!!, json.text("to")!!, now)
        "premove" -> json.text("uci")?.let { GameAction.SetPremove(it, now) }
            ?: GameAction.ClearPremove(json.text("reason") == "cancelled", now)
        "conn" -> GameAction.Connection(status(json.text("conn")!!), now)
        "syncFailed" -> GameAction.SyncFailed(now)
        "view" -> GameAction.View(json.int("ply"))
        "select" -> GameAction.Select(json.text("square"))
        "promotion" -> json.obj("open")?.let { GameAction.OpenPromotion(squares(it)) }
            ?: GameAction.ClosePromotion(json.bool("cancelled"))
        "resign" -> GameAction.ResignSheet(json.bool("open"))
        "toastClear" -> GameAction.ClearToast
        "toast" -> GameAction.ShowToast(toastCode(json.text("code")!!), now, params(json.obj("params")))
        "drawOffer" -> GameAction.OfferDraw(now)
        "drawAnswer" -> GameAction.AnswerDraw(json.bool("accept"), now)
        "rematchOffer" -> GameAction.OfferRematch(now, json.long("serverNow")!!)
        "rematchAnswer" -> GameAction.AnswerRematch(json.bool("accept"), now)
        "rematchCancel" -> GameAction.CancelRematch(now)
        "ready" -> GameAction.Ready(now)
        "confirmResign" -> GameAction.ConfirmResign(now)
        "abort" -> GameAction.Abort(now)
        "cmdAck" -> GameAction.Ack(GameCommand.entries.single { it.wire == json.text("cmd") }, ack(json.obj("ack")!!), now)
        "bot" -> GameAction.Bot(bot(json.obj("patch")!!, game.bot ?: BotGameView()))
        else -> error("unknown action $type")
    }
}

/** The web's `Out` as one line of text, for the messages of a failing test. */
fun effect(json: JsonObject, ref: String): String = when (json.text("type")) {
    "sync" -> "sync"
    "navigate" -> "open ${json.text("to")!!.removePrefix("/game/")} ${json.bool("acceptedRematch")}"
    else -> {
        val payload = json.obj("payload")!!
        check(payload.text("ref") == ref) { "the command names another game" }
        "${json.text("cmd")} " + payload.filterKeys { it != "ref" }.toSortedMap().map { (key, value) -> "$key=${value.jsonPrimitive.content}" }
    }
}

fun effect(effect: GameEffect): String = when (effect) {
    GameEffect.Sync -> "sync"
    is GameEffect.Open -> "open ${effect.ref} ${effect.accepted}"
    is GameEffect.Send -> "${effect.command.wire} []"
    is GameEffect.SendMove -> with(effect.move) {
        "game:move ${listOf("clientMoveId=$clientMoveId", "ply=$ply", "premove=${effect.premove}", "uci=$uci")}"
    }
}

fun viewState(json: JsonObject): GameViewState {
    val bars = json.obj("bars")!!
    val board = json.obj("board")!!
    val draw = json.obj("draw")!!
    return GameViewState(
        primary = GameScreenState.entries.single { it.key == json.text("primary") },
        modifiers = json.getValue("modifiers").jsonArray.map { key ->
            GameViewState.Modifier.entries.single { it.key == key.jsonPrimitive.content }
        }.toSet(),
        zone = GameViewState.Zone.entries.single { it.key == json.text("zone") },
        actions = GameViewState.Actions.entries.single { it.key == json.text("actions") },
        bar = json.text("bar")?.let { key -> GameViewState.OfferBar.entries.single { it.key == key } },
        toast = json.obj("toast")?.let(::toast),
        status = json.obj("status")?.let(::statusLine),
        me = playerBar(bars.obj("me")!!),
        opponent = playerBar(bars.obj("opp")!!),
        countdown = json.obj("countdown")?.let { line ->
            GameViewState.Countdown(
                GameViewState.Countdown.Kind.entries.single { it.key == line.text("kind") },
                line.long("endsAt")!!,
            )
        },
        tick = Side.ofWire(json.text("tick")),
        result = json.obj("result")?.let(::result),
        board = GameViewState.Board(
            fen = board.text("fen")!!,
            orientation = Side.ofWire(board.text("orientation"))!!,
            lastMove = board.value("lastMove")?.jsonArray?.map { it.jsonPrimitive.content }?.let { SquarePair(it[0], it[1]) },
            checkSquare = board.text("checkSquare"),
            dimmed = board.bool("dimmed"),
            ghost = board.obj("ghost")?.let { ghost ->
                GameViewState.Ghost(squares(ghost), GameViewState.Ghost.Kind.entries.single { it.key == ghost.text("kind") })
            },
            badges = board.getValue("badges").jsonArray.map { badge ->
                GameViewState.Badge(
                    badge.jsonObject.text("square")!!,
                    GameViewState.Badge.Kind.entries.single { it.key == badge.jsonObject.text("kind") },
                )
            },
            input = GameViewState.Board.Input.entries.single { it.key == board.text("input") },
        ),
        draw = GameViewState.DrawButton(sent = draw.text("label") == "sent", disabled = draw.bool("disabled")),
    )
}

private fun statusLine(json: JsonObject): GameViewState.Status {
    val params = json.obj("params")
    val code = json.text("code")
    val status: GameViewState.Status = when (code) {
        "selection_hint" -> GameViewState.Status.SelectionHint(params!!.text("square")!!)
        "first_move_note" -> GameViewState.Status.FirstMoveNote
        "rematch_your_note" -> GameViewState.Status.RematchYourNote(Side.ofWire(params!!.text("color"))!!)
        "check" -> GameViewState.Status.Check
        "choose_piece" -> GameViewState.Status.ChoosePiece
        "promotion_cancelled" -> GameViewState.Status.PromotionCancelled(params!!.text("square")!!)
        else -> error("unknown status $code")
    }
    check(status.code == code)
    return status
}

private fun playerBar(json: JsonObject) = GameViewState.Bar(
    side = Side.ofWire(json.text("side"))!!,
    state = GameViewState.BarState.entries.single { it.key == json.text("state") },
    sub = json.text("sub")?.let { key -> GameViewState.SubLine.entries.single { it.key == key } },
    material = json.int("material")!!,
    tag = json.text("tag")?.let { key -> GameViewState.Tag.entries.single { it.key == key } },
    online = json.bool("online"),
)

private fun result(json: JsonObject) = GameViewState.Result(
    kind = GameViewState.Result.Kind.entries.single { it.key == json.text("kind") },
    method = EndMethod.entries.single { it.key == json.text("method") },
    winner = Side.ofWire(json.text("winner")),
    ply = json.int("ply")!!,
    moveNumber = json.int("moveNo")!!,
    beforeFirstMove = json.bool("beforeFirstMove"),
    abortedBy = json.text("abortedBy")?.let { key -> GameViewState.Result.Aborter.entries.single { it.key == key } },
    spectator = json.bool("spectator"),
)

val JsonElement.string: String? get() = (this as? JsonPrimitive)?.contentOrNull
