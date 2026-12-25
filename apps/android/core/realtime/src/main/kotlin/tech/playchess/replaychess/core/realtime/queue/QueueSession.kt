package tech.playchess.replaychess.core.realtime.queue

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.random.Random

/** Searches for online opponents. */
@Singleton
class OnlineQueue @Inject internal constructor(
    private val hub: RealtimeHub,
    private val clock: ServerClock,
    private val here: HandledHere,
) {
    /**
     * Joins the queue at once and stays in it until the session is closed. One search per member: a second one moves the first
     * into the error "moved".
     *
     * @param rating of the member, for the bot when nobody could be asked. The answer of the server is better and replaces it.
     * @param position the reference of the position of the day, for the same case
     */
    fun search(search: QueueSearch, rating: Int, position: String? = null): QueueSession =
        QueueSession(search, rating, position, hub, clock, here)
}

/** What happens to a [QueueSession] once. */
sealed interface QueueSignal {
    /** Replace the screen with this game: the countdown is over, "Go to the Board", or a match that was missed meanwhile. */
    data class OpenGame(val ref: String) : QueueSignal

    /** The queue was left: back to the Play hub with the same choices. */
    data object Left : QueueSignal

    /** The membership ended: the paywall with the reason `expired`. */
    data object NotMember : QueueSignal

    /** Create this bot game with `POST /api/games` and open it, or call [QueueSession.botGameFailed]. */
    data class CreateBotGame(val game: NewGame) : QueueSignal
}

/**
 * One search (port of `useQueue.ts`). Every function returns at once and can be called from any thread. Keep the screen on
 * while [QueueState.isSearch]: in the background the search ends, because the server needs the socket.
 */
class QueueSession internal constructor(
    val search: QueueSearch,
    private val rating: Int,
    private val position: String?,
    private val hub: RealtimeHub,
    private val clock: ServerClock,
    private val here: HandledHere,
    private val random: Random = Random.Default,
) : AutoCloseable {
    private val scope get() = hub.scope
    private val models = MutableStateFlow(QueueModel())
    private val messages = Channel<QueueSignal>(Channel.UNLIMITED)

    private var isClosed = false
    private var subscription: AutoCloseable? = null
    private var background: Job? = null
    private var hold: AutoCloseable? = null
    private var marker: AutoCloseable? = null

    /** Counts the joins: the answer to an older one does not count any more. */
    private var round = 0

    /** Device time of the last join; 0: none yet. */
    private var joinedAt = 0L

    /** The next join, while the server wants us to wait. */
    private var nextJoin: Job? = null
    private var giveUp: Job? = null
    private var countdown: Job? = null

    /** A new token was tried: the old one may be from before online play was switched on for this member. */
    private var renewedToken = false

    /** The app is in the background and has left the queue. */
    private var isAway = false

    /** Joining again after the background: a match may have been made meanwhile. */
    private var isBack = false

    val model: StateFlow<QueueModel> = models.asStateFlow()

    /** For one collector. Nothing gets lost while nobody listens. */
    val signals: Flow<QueueSignal> = messages.receiveAsFlow()

    init {
        scope.launch {
            if (isClosed) return@launch
            subscription = hub.listen(Listener())
            background = scope.launch { hub.foreground.drop(1).collect { if (it) onForeground() else onBackground() } }
            marker = here.queue()
            hold = hub.hold(RealtimeHold.Queue)
            if (hub.status.value == RealtimeStatus.Offline) dispatch(QueueEvent.WentOffline)
            watchConnection()
            join()
        }
    }

    /** "Cancel Search": [QueueSignal.Left] follows, unless an opponent was found in this moment. */
    fun cancel() = act {
        dispatch(QueueEvent.Cancel)
        if (models.value.state == QueueState.Cancelling) {
            hub.request("queue:leave", json(), LEAVE_WAIT) {
                if (models.value.state == QueueState.Cancelling) messages.trySend(QueueSignal.Left)
            }
        }
    }

    /** "Try Again" and "Search Here Instead". */
    fun retry() = act {
        val before = models.value
        dispatch(QueueEvent.Retry)
        when {
            models.value == before -> Unit
            models.value.state == QueueState.Creating -> createBotGame()
            else -> join()
        }
    }

    /** "Play Against Bot". */
    fun playBot() = act {
        val before = models.value.state
        dispatch(QueueEvent.PlayBot)
        if (before != QueueState.Creating && models.value.state == QueueState.Creating) createBotGame()
    }

    /** [detail]: status and code of the API error. [retryAt]: when it was `rate_limited`, on the server clock. */
    fun botGameFailed(detail: String?, retryAt: Long? = null) = act { dispatch(QueueEvent.BotFailed(detail, retryAt)) }

    /** "Go to the Board", before the countdown is over. */
    fun goToBoard() = act { models.value.match?.let { openGame(it.event.gameRef) } }

    override fun close() {
        scope.launch {
            if (isClosed) return@launch
            isClosed = true
            subscription?.close()
            marker?.close()
            listOf(background, nextJoin, giveUp, countdown).forEach { it?.cancel() }
            messages.close()
            val held = hold
            if (models.value.state == QueueState.Matched) {
                // The game screen takes over the live socket.
                delay(MATCH_HOLD)
            } else {
                hub.request("queue:leave", json())
            }
            held?.close()
        }
    }

    private fun act(action: () -> Unit) {
        scope.launch { if (!isClosed) action() }
    }

    private fun dispatch(event: QueueEvent) {
        val before = models.value
        val after = reduceQueue(before, event)
        models.value = after
        if (after.state == before.state && after.error == before.error) return
        // On another device the other device plays the match, and this one says so.
        if (after.error?.kind == QueueErrorKind.Moved) {
            marker?.close()
            marker = null
        } else if (marker == null) {
            marker = here.queue()
        }
        if (after.error?.kind == QueueErrorKind.Paywall && before.error != after.error) messages.trySend(QueueSignal.NotMember)
        watchConnection()
    }

    // The queue on the server.

    private fun join() {
        val model = models.value
        if (isClosed || isAway || hub.status.value != RealtimeStatus.Live || !model.state.isSearch) return
        nextJoin?.cancel()
        val wait = JOIN_SPACING - (clock.deviceMillis() - joinedAt)
        if (joinedAt != 0L && wait > 0) return joinIn(wait)
        joinedAt = clock.deviceMillis()
        val sentAt = clock.nowMillis()
        val attempt = ++round
        val payload = json(
            "tc" to search.clock.key,
            "position" to search.start.key,
            "color" to when (search.color) {
                ColorChoice.White -> "w"
                ColorChoice.Black -> "b"
                ColorChoice.Random -> "random"
            },
            "since" to model.since,
        )
        hub.request("queue:join", payload) { answer ->
            if (attempt == round && !isClosed) onJoinAnswer(answer, sentAt)
        }
    }

    private fun joinIn(millis: Long) {
        nextJoin?.cancel()
        nextJoin = scope.launch {
            delay(millis)
            join()
        }
    }

    private fun onJoinAnswer(answer: CommandResult, sentAt: Long) {
        val now = clock.nowMillis()
        val wasBack = isBack
        isBack = false
        if (answer is CommandResult.Ok) {
            val ticket = answer.payload.decode(QueueTicket.serializer())
            return dispatch(if (ticket == null) QueueEvent.Refused(SocketErrorCode.INTERNAL, now) else QueueEvent.Joined(ticket, now, sentAt))
        }
        answer as CommandResult.Failed
        val retryAfter = answer.payload?.number("retryAfterMs")
        when {
            // The next connection joins again.
            answer.code == CommandResult.NOT_CONNECTED -> isBack = wasBack
            answer.code == CommandResult.TIMEOUT -> dispatch(QueueEvent.NoAnswer)
            // Not a punishment, only the limit of one join in two seconds.
            answer.code == SocketErrorCode.RATE_LIMITED && (retryAfter ?: 0) <= JOIN_SPACING -> joinIn(maxOf(250, retryAfter ?: JOIN_SPACING))
            answer.code == SocketErrorCode.NOT_ALLOWED && !renewedToken -> {
                renewedToken = true
                scope.launch { if (hub.renewToken()) join() else dispatch(QueueEvent.Refused(answer.code, now)) }
            }
            answer.code == SocketErrorCode.DRAINING -> {
                dispatch(QueueEvent.ServerRestarts)
                joinIn(DRAIN_RETRY)
            }
            else -> {
                val gameRef = answer.payload?.text("gameRef")
                dispatch(QueueEvent.Refused(answer.code, now, retryAfter, gameRef))
                // The match was made while the app was away and its event is lost.
                if (wasBack && answer.code == SocketErrorCode.ALREADY_IN_GAME && gameRef != null) openGame(gameRef)
            }
        }
    }

    private fun onPaired(match: QueueMatch) {
        dispatch(QueueEvent.Paired(match, clock.nowMillis()))
        val current = models.value.match ?: return
        if (models.value.state != QueueState.Matched || countdown != null) return
        isAway = false
        nextJoin?.cancel()
        countdown = scope.launch {
            delay(current.remaining(clock.nowMillis()) + OPEN_AFTER)
            openGame(match.gameRef)
        }
    }

    private var openedGame: String? = null

    private fun openGame(ref: String) {
        if (openedGame == ref) return
        openedGame = ref
        messages.trySend(QueueSignal.OpenGame(ref))
    }

    private fun createBotGame() {
        val ticket = models.value.join?.ticket
        val start = if (ticket != null) ticket.preview?.slug else position?.takeIf { search.start == OnlineStart.Legend }
        messages.trySend(QueueSignal.CreateBotGame(search.botGame(ticket?.rating?.value ?: rating, start, random)))
    }

    /** Ten seconds without a connection are an error, but only as long as nothing was found out yet. */
    private fun watchConnection() {
        val isWaiting = !isAway && models.value.state == QueueState.Initializing && hub.status.value != RealtimeStatus.Live
        if (!isWaiting) {
            giveUp?.cancel()
            giveUp = null
        } else if (giveUp == null) {
            giveUp = scope.launch {
                delay(CONNECT_GIVE_UP)
                giveUp = null
                dispatch(QueueEvent.NoConnection)
            }
        }
    }

    // The phone (`10` section 4.6).

    /** Leave cleanly: a match that nobody sees would be a no-show. A match that was found is played. */
    private fun onBackground() {
        val state = models.value.state
        if (isAway || !(state.isSearch || state == QueueState.Offline)) return
        isAway = true
        nextJoin?.cancel()
        round++
        // A match can still come before the answer; then the app is not away any more.
        hub.request("queue:leave", json(), LEAVE_WAIT) { if (isAway) letGo() }
        if (hub.status.value != RealtimeStatus.Live) letGo()
        watchConnection()
    }

    private fun letGo() {
        hold?.close()
        hold = null
    }

    /** Shortly after leaving, the wait goes on. Later the member has to say that they still want to play. */
    private fun onForeground() {
        if (!isAway) return
        isAway = false
        if (hold == null) hold = hub.hold(RealtimeHold.Queue)
        val model = models.value
        val now = clock.nowMillis()
        if (!model.state.isSearch && model.state != QueueState.Offline) return
        if (model.since != null && now - model.since > SINCE_LIMIT) {
            dispatch(QueueEvent.WentOffline)
            dispatch(QueueEvent.CameOnline)
            dispatch(QueueEvent.NobodyFound(searchedMillis = minOf(now - model.since, SEARCH_LIMIT)))
            return
        }
        isBack = true
        dispatch(QueueEvent.WentOffline)
        if (hub.status.value != RealtimeStatus.Offline) dispatch(QueueEvent.CameOnline)
        join()
    }

    private inner class Listener : RealtimeHub.Listener {
        override fun onStatus(status: RealtimeStatus) {
            if (isAway) return
            if (status == RealtimeStatus.Offline) {
                dispatch(QueueEvent.WentOffline)
            } else if (models.value.state == QueueState.Offline) {
                dispatch(QueueEvent.CameOnline)
                // The same connection goes on: nobody else will join.
                val before = round
                scope.launch { if (before == round && nextJoin?.isActive != true) join() }
            }
            watchConnection()
        }

        override fun onConnected() = join()

        override fun onEvent(name: String, payload: JsonObject) {
            when (name) {
                "queue:status" -> payload.child("range")?.decode(QueueRange.serializer())?.let {
                    dispatch(QueueEvent.RangeWidened(it, merged = payload.flag("merged")))
                }
                "queue:held" -> payload.number("until")?.let { dispatch(QueueEvent.HeldBack(it, clock.nowMillis())) }
                "queue:matched" -> payload.decode(QueueMatch.serializer())?.let(::onPaired)
                "queue:timeout" -> dispatch(QueueEvent.NobodyFound(payload.number("searchedMs") ?: 0))
                "queue:moved" -> dispatch(QueueEvent.MovedAway)
                "server:restarting" -> dispatch(QueueEvent.ServerRestarts)
                "game:error" -> when (payload.text("code")) {
                    SocketErrorCode.INTERNAL -> dispatch(QueueEvent.NoGame)
                    // A game of this member began on another device, so the search ended.
                    SocketErrorCode.ALREADY_IN_GAME -> dispatch(
                        QueueEvent.Refused(SocketErrorCode.ALREADY_IN_GAME, clock.nowMillis(), gameRef = payload.text("ref")),
                    )
                }
            }
        }
    }

    private companion object {
        const val JOIN_SPACING = 2_000L
        const val CONNECT_GIVE_UP = 10_000L
        const val LEAVE_WAIT = 2_000L
        const val OPEN_AFTER = 1_000L
        const val DRAIN_RETRY = 3_000L
        const val MATCH_HOLD = 5_000L

        /** The server takes up a search that began at most this long ago. */
        const val SINCE_LIMIT = 70_000L

        /** The server's own limit of a search. */
        const val SEARCH_LIMIT = 60_000L
    }
}
