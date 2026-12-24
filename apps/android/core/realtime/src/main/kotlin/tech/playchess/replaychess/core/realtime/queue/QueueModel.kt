package tech.playchess.replaychess.core.realtime.queue

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.ChallengePosition
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.OnlineStart

// One search for an online opponent (`10` section 4), a port of apps/web/features/play/queue/queue-machine.ts:
//
//   Initializing -> Searching -> Widened --+
//        |              | +-> Matched (countdown, then the game opens)
//        |              +-> Timeout -> Creating (a bot game from the same position)
//        |              +-> Cancelling -> back to the Play hub
//        |              +-> Error (moved) / Offline (joins again and the wait goes on)
//        +-> Error (refused, no answer, 10 seconds without a connection)
//
// All times are on the server clock. An answer carries the server's own time, so the last few milliseconds between that
// clock and this phone's idea of it are kept as an `offset` with each answer.

/** What the member asked for. */
data class QueueSearch(
    val clock: ClockPreset,
    val start: OnlineStart = OnlineStart.Legend,
    val color: ColorChoice = ColorChoice.Random,
) {
    constructor(route: AppRoute.Queue) : this(route.clock, route.start ?: OnlineStart.Legend, route.color ?: ColorChoice.Random)
}

/** The ratings that can be paired now, such as 1084 to 1284, which is [plusMinus] 100. */
@Serializable
data class QueueRange(val min: Int = 0, val max: Int = 0, val plusMinus: Int = 0)

/** What the server answers to `queue:join`. */
@Serializable
data class QueueTicket(
    val poolKey: String = "",
    val pool: TimeClass = TimeClass.Unknown,
    /** Key of a [ClockPreset]. */
    val preset: String,
    /** When this search began, also when it goes on after a reconnect. */
    val joinedAt: Long,
    val serverNow: Long,
    val rating: Rating = Rating(),
    val range: QueueRange = QueueRange(),
    val widenAt: Long,
    /** When other clocks of the pool can match too; null: never. */
    val mergeAt: Long? = null,
    val timeoutAt: Long,
    /** 0 or 30. */
    val studySeconds: Int = 0,
    /** The position of the day; null: the usual start. */
    val preview: ChallengePosition? = null,
) {
    @Serializable
    data class Rating(val value: Int = 0, val provisional: Boolean = false)
}

@Serializable
data class QueueOpponent(
    val ref: String,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val rating: Int = 0,
    val provisional: Boolean = false,
)

/** `queue:matched`. */
@Serializable
data class QueueMatch(
    val gameRef: String,
    val you: Side,
    val opponent: QueueOpponent,
    /** Key of a [ClockPreset]. With [merged] it can be another one than the member asked for. */
    val preset: String,
    val merged: Boolean = false,
    val rated: Boolean = false,
    /** Casual, because the two played their rated games of the day already. */
    val pairCap: Boolean = false,
    val startsAt: Long,
    val serverNow: Long,
)

enum class QueueState {
    Initializing,
    Searching,

    /** Searching with a wider range. */
    Widened,
    Cancelling,
    Error,
    Offline,
    Matched,

    /** Nobody came. */
    Timeout,

    /** The bot game is being created. */
    Creating,
    ;

    /** In these states a new connection joins the queue again. */
    val isSearch: Boolean get() = this == Initializing || this == Searching || this == Widened
}

enum class QueueErrorKind {
    Default,

    /** [QueueError.gameRef] has to be finished first. */
    InGame,

    /** Too many aborted games: "Try Again" works from [QueueError.retryAt] on. */
    RateLimited,

    /** The search goes on on another device. */
    Moved,
    BotFailed,

    /** The membership ended. The screen leaves, see [QueueSignal.NotMember]. */
    Paywall,
}

/** `queue_error.code` of the analytics. */
enum class QueueErrorCode(val key: String) {
    Timeout("timeout"),
    Connect("connect"),
    AlreadyInGame("already_in_game"),
    RateLimited("rate_limited"),
    Moved("moved"),
    Internal("internal"),
}

data class QueueError(
    val kind: QueueErrorKind,
    val code: QueueErrorCode,
    val gameRef: String? = null,
    val retryAt: Long? = null,
    /** The API's code of a failed bot game, for support. Never shown as a sentence. */
    val detail: String? = null,
)

data class QueueModel(
    val state: QueueState = QueueState.Initializing,
    val join: Join? = null,
    /** The search goes on from here after a reconnect. Null: a new search. */
    val since: Long? = null,
    val widened: Widened? = null,
    /** The only opponent in the queue is the one who was just played. */
    val held: Held? = null,
    val match: Match? = null,
    val error: QueueError? = null,
    val searchedMillis: Long? = null,
    /** The server is being updated: "rejoining in a few seconds" until the next answer. */
    val restarting: Boolean = false,
    /** Goes up with every new attempt. */
    val attempt: Int = 0,
    /** The state that [QueueState.Cancelling] left. */
    val cancelledFrom: QueueState? = null,
) {
    data class Join(
        val ticket: QueueTicket,
        /** Milliseconds to add to the server clock of this phone. */
        val offset: Long,
        /** How long the answer took. */
        val answeredIn: Long,
    ) {
        /** How long the search has been going on at [now]. */
        fun elapsed(now: Long): Long = maxOf(0, now + offset - ticket.joinedAt)
    }

    data class Widened(val range: QueueRange, val merged: Boolean)

    data class Held(
        /** From then on the two can be paired again. */
        val until: Long,
        /** Whole seconds left when the server said so. */
        val seconds: Int? = null,
    )

    data class Match(val event: QueueMatch, val offset: Long, val receivedAt: Long) {
        /** Until the countdown is over; 0 afterwards. */
        fun remaining(now: Long): Long = maxOf(0, event.startsAt - (now + offset))

        /** What the countdown started from. */
        val total: Long get() = maxOf(1, event.startsAt - event.serverNow)
    }

    /** The banner about [held] counts down: whole seconds left at [now], or null when that is not known. */
    fun heldSeconds(now: Long): Int? {
        val until = held?.until ?: return null
        val offset = join?.offset ?: return null
        return ceilSeconds(until - (now + offset))
    }

    /** The pool of the search: what the server said, else the pool of the clock. */
    fun pool(search: QueueSearch): TimeClass = join?.ticket?.pool?.takeIf { it != TimeClass.Unknown } ?: search.clock.ratingPool
}

internal fun ceilSeconds(millis: Long): Int = maxOf(0, Math.ceilDiv(millis, 1_000)).toInt()
