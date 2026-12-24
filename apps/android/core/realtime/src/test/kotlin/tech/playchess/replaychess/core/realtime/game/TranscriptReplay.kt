package tech.playchess.replaychess.core.realtime.game

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.testing.Repo
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/** Plays one transcript for one [role]: `w`, `b` or `s`. */
class TranscriptReplay(private val transcript: JsonObject, private val role: String) {
    private var game: ClientGame? = null
    private val start = transcript.number("t0")!!
    private var shift = 0L

    /** The time of the last step. */
    var now = start
        private set

    fun view(): GameViewState? = game()?.viewState(now)

    /** The game after the last step, or null when [role] has none. */
    fun game(): ClientGame? {
        for (step in transcript.getValue("steps").jsonArray) step(step.jsonObject)
        return game
    }

    private fun act(action: GameAction) {
        game = game?.let { reduceGame(it, action).game }
    }

    private fun step(step: JsonObject) {
        now = start + step.number("t")!! + shift
        val mine = step.text("actor") == role
        when {
            "snapshot" in step -> if (mine) {
                val state = gameState(step.getValue("snapshot"))
                val isBot = state.mode == GameMode.Bot
                game = ClientGame.open(state, now = now, bot = isBot)
                if (isBot) act(GameAction.Replace(state, GameAction.Reason.Local, now))
            }
            "event" in step -> if (step.getValue("to").jsonArray.any { it.jsonPrimitive.content == role }) {
                val name = step.text("event")!!
                act(GameAction.Event(checkNotNull(GameEvent.decode(name, step.child("payload")!!)) { "cannot read $step" }, now))
            }
            !mine -> Unit
            "local" in step -> local(step.text("local")!!, step.child("args") ?: JsonObject(emptyMap()))
            else -> command(step.text("send")!!, step.child("payload") ?: JsonObject(emptyMap()), step.child("ack"))
        }
    }

    private fun local(what: String, args: JsonObject) {
        val squares = args.text("uci")?.let(GameRules::squares)
        when (what) {
            "disconnect" -> act(GameAction.Connection(RealtimeStatus.Reconnecting, now))
            "reconnect" -> act(GameAction.Connection(RealtimeStatus.Live, now))
            "advance" -> {
                shift += args.number("ms") ?: 0
                now += args.number("ms") ?: 0
            }
            "select" -> act(GameAction.Select(args.text("square")?.ifEmpty { null }))
            "premove" -> act(GameAction.SetPremove(args.text("uci")!!, now))
            "cancel_premove" -> act(GameAction.ClearPremove(byViewer = true, now))
            "drop_illegal" -> act(GameAction.Illegal(squares!!.from, squares.to, now))
            "promotion_open" -> act(GameAction.OpenPromotion(squares!!))
            "promotion_cancel" -> act(GameAction.ClosePromotion(cancelled = true))
            "view_ply" -> act(GameAction.View(args.number("ply")!!.toInt()))
            "back_to_live" -> act(GameAction.View(null))
            "open_resign_confirm" -> act(GameAction.ResignSheet(open = true))
            "ack_timeout", "sync_failed" -> act(GameAction.SyncFailed(now))
            else -> error("unknown local step $what")
        }
    }

    private fun command(name: String, payload: JsonObject, ack: JsonObject?) {
        when (name) {
            "game:join", "spectate:join", "game:sync" -> {
                val state = ack?.takeIf { it.flag("ok") }?.child("state")?.let(::gameState) ?: return
                if (game == null) game = ClientGame.open(state, connection = RealtimeStatus.Live, now = now)
                val reason = if (name == "game:sync") GameAction.Reason.Sync else GameAction.Reason.Join
                act(GameAction.Replace(state, reason, now))
            }
            "game:move" -> {
                val before = game ?: return
                val premove = payload.flag("premove")
                // The reducer sends a premove by itself after the move of the opponent.
                val id = before.pending?.clientMoveId?.takeIf { premove } ?: payload.text("clientMoveId")!!
                if (!premove) act(GameAction.Move(payload.text("uci")!!, id, now, serverNow = now))
                ack?.let { act(GameAction.MoveAck(id, ack(it), now)) }
            }
            else -> {
                val command = GameCommand.entries.singleOrNull { it.wire == name } ?: return
                act(optimistic(command))
                ack?.let { act(GameAction.Ack(command, ack(it), now)) }
            }
        }
    }

    private fun optimistic(command: GameCommand): GameAction = when (command) {
        GameCommand.Ready -> GameAction.Ready(now)
        GameCommand.Abort -> GameAction.Abort(now)
        GameCommand.Resign -> GameAction.ConfirmResign(now)
        GameCommand.DrawOffer -> GameAction.OfferDraw(now)
        GameCommand.DrawAccept -> GameAction.AnswerDraw(accept = true, now)
        GameCommand.DrawDecline -> GameAction.AnswerDraw(accept = false, now)
        GameCommand.RematchOffer -> GameAction.OfferRematch(now, serverNow = now)
        GameCommand.RematchAccept -> GameAction.AnswerRematch(accept = true, now)
        GameCommand.RematchDecline -> GameAction.AnswerRematch(accept = false, now)
        GameCommand.RematchCancel -> GameAction.CancelRematch(now)
        GameCommand.Move, GameCommand.Sync -> error("$command has its own step")
    }
}

/** The game at the end of the transcript [name], as White sees it, and the time there. */
fun transcriptGame(name: String): Pair<ClientGame, Long> {
    val replay = TranscriptReplay(Repo.json("packages/chess-fixtures/socket/transcripts/$name.json"), "w")
    return checkNotNull(replay.game()) to replay.now
}
