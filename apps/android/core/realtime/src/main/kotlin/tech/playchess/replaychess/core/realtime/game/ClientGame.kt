package tech.playchess.replaychess.core.realtime.game

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RematchOffer
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.viewerSide

// The state of one open game, a port of packages/game-core/src/client/reducer.ts: what the server said, plus what only this
// phone knows (the move that waits for its ack, the move that waits for the connection, the premove, the viewed ply).
// `reduceGame` in GameReducer.kt is the only thing that changes it.

enum class GameToastKind { Good, Warn, Info, Bad }

/** What a short message on the game screen says. The words belong to the game screen (`03` section 14). */
enum class GameToastCode(val key: String, val kind: GameToastKind) {
    Illegal("illegal", GameToastKind.Bad),
    Rejected("rejected", GameToastKind.Bad),
    PremoveSet("premove_set", GameToastKind.Warn),
    PremoveCancelled("premove_cancelled", GameToastKind.Info),
    DrawDeclined("draw_declined", GameToastKind.Info),
    DrawDeclinedSelf("draw_declined_self", GameToastKind.Info),
    DrawCooldown("draw_cooldown", GameToastKind.Info),
    RematchDeclined("rematch_declined", GameToastKind.Info),
    RematchExpired("rematch_expired", GameToastKind.Info),
    RematchAccepted("rematch_accepted", GameToastKind.Good),
    RematchPaywall("rematch_paywall", GameToastKind.Info),
    OpponentDisconnected("opp_disconnected", GameToastKind.Warn),
    OpponentReconnected("opp_reconnected", GameToastKind.Good),
    Reconnected("reconnected", GameToastKind.Good),
    OutboxFull("outbox_full", GameToastKind.Warn),
    ServerError("server_error", GameToastKind.Bad),
    RateLimited("rate_limited", GameToastKind.Info),
    Draining("draining", GameToastKind.Info),
    TookBack("took_back", GameToastKind.Info),
    EngineDeclinedDraw("engine_declined_draw", GameToastKind.Info),
    EngineDrawOffered("engine_draw_offered", GameToastKind.Info),
    Hint("hint", GameToastKind.Info),

    /** A rated pairing that the limit of rated games per pair made casual. */
    PairCap("pair_cap", GameToastKind.Info),

    /** Made by the view state, never stored. */
    StudyReconnect("study_reconnect", GameToastKind.Warn),
}

data class GameToast(
    val code: GameToastCode,
    /** On the clock of the `now` in the actions. */
    val at: Long,
    val params: Params = Params.None,
) {
    val kind: GameToastKind get() = code.kind

    /** Values for the words. Each code uses only its own. */
    data class Params(
        /** [GameToastCode.Illegal]: the whole sentence. */
        val text: String? = null,
        /**
         * [GameToastCode.Illegal]: the rule. [GameToastCode.PremoveCancelled]: `illegal` or `cancelled`.
         * [GameToastCode.RematchExpired]: `timeout`, `left`, `closed` or `unavailable`.
         */
        val reason: String? = null,
        /** [GameToastCode.PremoveSet] */
        val uci: String? = null,
        /** [GameToastCode.Reconnected]: the move that was sent. */
        val san: String? = null,
        /** [GameToastCode.Rejected]: the server's reason. */
        val code: String? = null,
        /** [GameToastCode.DrawCooldown] and [GameToastCode.DrawDeclined]: an absolute ply. */
        val canOfferAtPly: Int? = null,
        /** [GameToastCode.OpponentDisconnected]: when the game ends without them. */
        val graceEndsAt: Long? = null,
        /** [GameToastCode.RematchAccepted]: the viewer's side. */
        val side: Side? = null,
    ) {
        companion object {
            val None = Params()
        }
    }
}

/** An own move the server has not confirmed yet. */
data class QueuedMove(
    val clientMoveId: String,
    val uci: String,
    /** Absolute plies already played when the move was made; the move becomes [ply] + 1. */
    val ply: Int,
    val san: String,
)

data class Premove(val uci: String, val from: String, val to: String)

/** What the screen of a bot game adds. Bot games run on the phone and use the same [ClientGame]. */
data class BotGameView(
    val thinking: Boolean = false,
    val hint: Hint? = null,
    val engineError: Boolean = false,
    val creating: Creating? = null,
    /** Why the last Rematch or Restart failed, until the next press. */
    val createError: ApiError? = null,
    /** True until the journal is read: the clocks hide their digits, so they never count up. */
    val clocksPending: Boolean = false,
) {
    /** [level] is 1 or 2. */
    data class Hint(val level: Int, val text: String, val arrow: SquarePair? = null)

    enum class Creating { Rematch, Restart }
}

data class ClientGame(
    val state: GameSnapshot,
    /** False until the server answered the join (or a local game started). */
    val joined: Boolean = false,
    val connection: RealtimeStatus = RealtimeStatus.Connecting,
    /** When the connection went down, on the clock of `now`. Null while live and after the rejoin. */
    val disconnectedAt: Long? = null,
    val lastServerMessageAt: Long = 0,
    /** The server said when it restarts (its own clock). */
    val restartingAt: Long? = null,
    /** Shown on the board and sent, not confirmed yet. */
    val pending: QueuedMove? = null,
    /** Made without a connection: sent when it is back. At most one. */
    val outbox: QueuedMove? = null,
    val premove: Premove? = null,
    val needsSync: Boolean = false,
    val syncFailures: Int = 0,
    val serverError: Boolean = false,
    /** The absolute ply shown while the viewer looks through the moves. Null = the live position. */
    val view: Int? = null,
    /** The opponent moved meanwhile. */
    val flashBackToLive: Boolean = false,
    val selected: String? = null,
    /** A pawn waits for the choice of its new piece. */
    val promotion: SquarePair? = null,
    /** The square the pawn went back to. */
    val promotionCancelled: String? = null,
    val resignOpen: Boolean = false,
    val toast: GameToast? = null,
    /** The game ended while it was open here. */
    val sawEnd: Boolean = false,
    /** The game was over before it was opened. */
    val alreadyEnded: Boolean = false,
    val rematchStarted: String? = null,
    /** This viewer accepted the rematch that made this game. */
    val acceptedRematch: Boolean = false,
    /** The server refused a rematch for good: offer a new challenge instead. */
    val rematchClosed: Boolean = false,
    val optimistic: Optimistic = Optimistic(),
    /** False right after a snapshot, so the pieces do not all slide. */
    val animate: Boolean = true,
    val bot: BotGameView? = null,
) {
    /** What an optimistic command changed, for the way back. */
    data class Optimistic(
        val draw: Previous<DrawOffer>? = null,
        val drawAnswer: Previous<DrawOffer>? = null,
        val rematch: Previous<RematchOffer>? = null,
        val rematchAnswer: Previous<RematchOffer>? = null,
        val ready: Boolean = false,
    ) {
        data class Previous<out T>(val value: T?)
    }

    /** The side the viewer plays; null for a spectator. */
    val side: Side? get() = state.viewerSide

    val isConnectionDown: Boolean
        get() = connection == RealtimeStatus.Reconnecting || connection == RealtimeStatus.Offline

    /** "Reload Game" appears when the connection has been down this long. */
    fun showsReload(now: Long): Boolean = disconnectedAt != null && now - disconnectedAt >= GameTiming.RELOAD_AFTER

    companion object {
        /** [now]: see [GameAction]. */
        fun open(
            state: GameSnapshot,
            joined: Boolean = false,
            connection: RealtimeStatus = RealtimeStatus.Connecting,
            now: Long = 0,
            bot: Boolean = false,
            acceptedRematch: Boolean = false,
        ): ClientGame = ClientGame(
            state = state,
            joined = joined,
            connection = connection,
            lastServerMessageAt = now,
            alreadyEnded = joined && endedLongAgo(state, now),
            acceptedRematch = acceptedRematch,
            bot = if (bot) BotGameView() else null,
        )
    }
}

/** The game was over before this screen could have seen it. */
internal fun endedLongAgo(state: GameSnapshot, now: Long): Boolean {
    if (state.phase != GameTurnPhase.Ended) return false
    if (state.rematch != null) return false // An open offer means the players are still here.
    val at = state.result?.endedAt ?: return true
    return now - at > GameTiming.ALREADY_ENDED_AFTER
}

/** Times of the game protocol in milliseconds (packages/game-core/src/constants.ts). */
object GameTiming {
    /** Below this the running clock shows tenths and counts as low. */
    const val LOW_TIME = 10_000L

    /** The study countdown is larger for its last seconds. */
    const val STUDY_LAST = 5_000L
    const val GRACE = 30_000L
    const val REMATCH = 30_000L

    /** "Reload Game" shows this long after the connection went down. */
    const val RELOAD_AFTER = 25_000L

    /** After a decline the offerer may offer again this many plies later. */
    const val DRAW_COOLDOWN_PLIES = 4
    const val ALREADY_ENDED_AFTER = 120_000L
    const val SYNC_FAILURES_FOR_ERROR = 3
}

/** The commands of a game that the reducer sends. */
enum class GameCommand(val wire: String) {
    Move("game:move"),
    Sync("game:sync"),
    Ready("study:ready"),
    Abort("game:abort"),
    Resign("game:resign"),
    DrawOffer("draw:offer"),
    DrawAccept("draw:accept"),
    DrawDecline("draw:decline"),
    RematchOffer("rematch:offer"),
    RematchAccept("rematch:accept"),
    RematchDecline("rematch:decline"),
    RematchCancel("rematch:cancel"),
}

/** What a step asks its owner to do. */
sealed interface GameEffect {
    data class SendMove(val move: QueuedMove, val premove: Boolean) : GameEffect

    /** Send [command] with the reference of the game. */
    data class Send(val command: GameCommand) : GameEffect

    /** Ask for a snapshot (`game:sync`). */
    data object Sync : GameEffect

    /** Open the rematch. [accepted]: this viewer accepted it, so the new game does not say that somebody did. */
    data class Open(val ref: String, val accepted: Boolean) : GameEffect
}

/**
 * Everything that can happen to a game. `now` measures time within the game and may be any steady clock, but always the same
 * one ([LiveGame] uses the server clock); `serverNow` is compared with the times that the server sends.
 */
sealed interface GameAction {
    enum class Reason { Join, Sync, Snapshot, Local }

    data class Replace(val state: GameSnapshot, val reason: Reason, val now: Long) : GameAction
    data class Event(val event: GameEvent, val now: Long) : GameAction
    data class Move(val uci: String, val clientMoveId: String, val now: Long, val serverNow: Long) : GameAction
    data class MoveAck(val clientMoveId: String, val ack: CommandResult, val now: Long) : GameAction
    data class MoveTimeout(val clientMoveId: String) : GameAction

    /** A piece was dropped where it cannot go. */
    data class Illegal(val from: String, val to: String, val now: Long) : GameAction
    data class SetPremove(val uci: String, val now: Long) : GameAction

    /** [byViewer]: a message says so. */
    data class ClearPremove(val byViewer: Boolean, val now: Long) : GameAction
    data class Connection(val status: RealtimeStatus, val now: Long) : GameAction
    data class SyncFailed(val now: Long) : GameAction

    /** Null = back to the live position. */
    data class View(val ply: Int?) : GameAction
    data class Select(val square: String?) : GameAction
    data class OpenPromotion(val squares: SquarePair) : GameAction
    data class ClosePromotion(val cancelled: Boolean) : GameAction
    data class ResignSheet(val open: Boolean) : GameAction
    data object ClearToast : GameAction
    data class ShowToast(val code: GameToastCode, val now: Long, val params: GameToast.Params = GameToast.Params.None) : GameAction
    data class OfferDraw(val now: Long) : GameAction
    data class AnswerDraw(val accept: Boolean, val now: Long) : GameAction
    data class OfferRematch(val now: Long, val serverNow: Long) : GameAction
    data class AnswerRematch(val accept: Boolean, val now: Long) : GameAction
    data class CancelRematch(val now: Long) : GameAction
    data class Ready(val now: Long) : GameAction
    data class ConfirmResign(val now: Long) : GameAction
    data class Abort(val now: Long) : GameAction
    data class Ack(val command: GameCommand, val ack: CommandResult, val now: Long) : GameAction

    /** Bot games: replaces the bot part. */
    data class Bot(val view: BotGameView) : GameAction
}
