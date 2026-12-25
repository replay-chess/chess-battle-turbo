package tech.playchess.replaychess.core.realtime.game

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RatingChange
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.gotNoAnswer
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlin.random.Random

/** Opens games against people, for players and for spectators. */
@Singleton
class LiveGames @Inject internal constructor(private val hub: RealtimeHub, private val clock: ServerClock) {
    /** The new game must not tell the player who accepted that "martin_k accepted". */
    private val acceptedRematches = MutableStateFlow(emptySet<String>())

    /**
     * Joins the game that `GET /api/games/{ref}` answered with and keeps it in step until it is closed. [detail] can be shown
     * meanwhile. Not for bot games: they run on the phone.
     */
    fun open(detail: GameDetail): LiveGame = LiveGame(
        detail,
        acceptedRematch = detail.snapshot.ref in acceptedRematches.value,
        hub = hub,
        clock = clock,
        onAccepted = { ref -> acceptedRematches.update { it + ref } },
    )
}

/** What happens to a [LiveGame] once and is not part of its state. */
sealed interface GameSignal {
    /** The rematch starts: replace the screen with this game. */
    data class OpenGame(val ref: String) : GameSignal

    /** The game does not exist, or it is not for this viewer: "Game Not Found". */
    data object NotFound : GameSignal

    /** The membership ended: the paywall with the reason `expired`. */
    data object NotMember : GameSignal

    /** The game ended while it was open here. */
    data object Ended : GameSignal

    /** The ratings of both players changed: what the app shows of the own rating is out of date. */
    data class Rated(val ratings: Sides<RatingChange>) : GameSignal
}

/**
 * One game on the socket (port of `useGameSocket.ts`): joins its room after every connect, plays the events into [game] and
 * sends what the viewer does. Every function returns at once and can be called from any thread; the board shows an own move
 * before the server has seen it.
 *
 * Call [close] when the screen goes away.
 */
class LiveGame internal constructor(
    detail: GameDetail,
    acceptedRematch: Boolean,
    private val hub: RealtimeHub,
    private val clock: ServerClock,
    private val onAccepted: (ref: String) -> Unit = {},
    private val random: Random = Random.Default,
) : AutoCloseable {
    val ref: String = detail.snapshot.ref

    private val scope get() = hub.scope
    private val isPlayer = detail.snapshot.viewerSide != null
    private val games = MutableStateFlow(
        ClientGame.open(detail.snapshot, now = clock.nowMillis(), acceptedRematch = acceptedRematch),
    )
    private val results = MutableStateFlow(detail.ratings?.let { GameEvent.Result(seq = 0, ratings = it) })
    private val messages = Channel<GameSignal>(Channel.UNLIMITED)

    /** Whether to say, once, that the two have played too many rated games today. */
    private var tellPairCap = detail.pairCapped
    private var isClosed = false

    /** The viewer said yes to the rematch. */
    private var accepted = false
    private val opened = mutableSetOf<String>()

    /** One for every connection. The join of an older connection does not count any more. */
    private var round = 0
    private var isSyncing = false
    private var hold: Pair<RealtimeHold, AutoCloseable>? = null
    private var pings: Job? = null
    private var subscription: AutoCloseable? = null

    val game: StateFlow<ClientGame> = games.asStateFlow()

    /** Ratings, arena points and whether a review is on its way, a moment after the end. */
    val result: StateFlow<GameEvent.Result?> = results.asStateFlow()

    /** For one collector. Nothing gets lost while nobody listens. */
    val signals: Flow<GameSignal> = messages.receiveAsFlow()

    init {
        scope.launch {
            if (isClosed) return@launch
            subscription = hub.listen(Listener())
            holdSocket()
            dispatch(GameAction.Connection(hub.status.value, now()))
            if (hub.status.value == RealtimeStatus.Live) join(++round)
        }
    }

    // What the viewer does.

    /** [uci] without the new piece opens the choice of the piece when a pawn reaches the last rank. */
    fun move(uci: String) = act { GameAction.Move(uci, nextMoveId(), now(), clock.nowMillis()) }

    /** A piece was dropped where it cannot go: a message says why. */
    fun illegalMove(from: String, to: String) = act { GameAction.Illegal(from, to, now()) }

    fun premove(uci: String) = act { GameAction.SetPremove(uci, now()) }

    fun cancelPremove() = act { GameAction.ClearPremove(byViewer = true, now()) }

    fun ready() = act { GameAction.Ready(now()) }

    fun abort() = act { GameAction.Abort(now()) }

    fun resign() = act { GameAction.ConfirmResign(now()) }

    fun offerDraw() = act { GameAction.OfferDraw(now()) }

    fun answerDraw(accept: Boolean) = act { GameAction.AnswerDraw(accept, now()) }

    fun offerRematch() = act { GameAction.OfferRematch(now(), clock.nowMillis()) }

    fun answerRematch(accept: Boolean) = act {
        accepted = accept
        GameAction.AnswerRematch(accept, now())
    }

    fun cancelRematch() = act { GameAction.CancelRematch(now()) }

    /** An absolute ply; null goes back to the live position. */
    fun view(ply: Int?) = act { GameAction.View(ply) }

    fun select(square: String?) = act { GameAction.Select(square) }

    /** Closes the choice of the new piece without a move. To choose, call [move] with the piece. */
    fun cancelPromotion() = act { GameAction.ClosePromotion(cancelled = true) }

    fun showResign(open: Boolean) = act { GameAction.ResignSheet(open) }

    fun clearToast() = act { GameAction.ClearToast }

    /** "Reload Game": false means that the socket cannot help, so load the game over HTTP and open it again. */
    suspend fun reload(): Boolean = suspendCancellableCoroutine { waiting ->
        scope.launch { sync { if (waiting.isActive) waiting.resume(it) } }
    }

    override fun close() {
        scope.launch {
            if (isClosed) return@launch
            isClosed = true
            subscription?.close()
            pings?.cancel()
            hub.request("game:leave", json("ref" to ref))
            hold?.second?.close()
            hold = null
            messages.close()
        }
    }

    // The game.

    /** Every time of a game is on the server's clock, so the screen counts all of them down in the same way. */
    private fun now(): Long = clock.nowMillis()

    private fun act(action: () -> GameAction) {
        scope.launch { dispatch(action()) }
    }

    private fun dispatch(action: GameAction) {
        if (isClosed) return
        val before = games.value
        val step = reduceGame(before, action)
        games.value = step.game
        if (step.game.sawEnd && !before.sawEnd) messages.trySend(GameSignal.Ended)
        holdSocket()
        step.effects.forEach(::run)
    }

    private fun run(effect: GameEffect) {
        when (effect) {
            is GameEffect.SendMove -> sendMove(effect.move, effect.premove, MOVE_RETRIES)
            is GameEffect.Send -> hub.request(effect.command.wire, json("ref" to ref)) { answer ->
                dispatch(GameAction.Ack(effect.command, answer, now()))
            }
            GameEffect.Sync -> sync()
            is GameEffect.Open -> {
                // The event for everybody and the answer to this player both open the new game, in either order.
                if (effect.accepted || accepted) onAccepted(effect.ref)
                if (opened.add(effect.ref)) messages.trySend(GameSignal.OpenGame(effect.ref))
            }
        }
    }

    /** A move that came too fast is sent again as soon as the server allows it, for as long as the board shows it. */
    private fun sendMove(move: QueuedMove, premove: Boolean, retries: Int) {
        val payload = json(
            "ref" to ref,
            "ply" to move.ply,
            "uci" to move.uci,
            "clientMoveId" to move.clientMoveId,
            "premove" to premove,
        )
        hub.request("game:move", payload) { answer ->
            when {
                answer !is CommandResult.Failed -> dispatch(GameAction.MoveAck(move.clientMoveId, answer, now()))
                answer.gotNoAnswer -> dispatch(GameAction.MoveTimeout(move.clientMoveId))
                answer.code == SocketErrorCode.RATE_LIMITED && retries > 0 && isPending(move) -> scope.launch {
                    val wait = answer.payload?.number("retryAfterMs") ?: LONGEST_MOVE_RETRY
                    delay(wait.coerceIn(0, LONGEST_MOVE_RETRY))
                    if (isPending(move)) {
                        sendMove(move, premove, retries - 1)
                    } else {
                        dispatch(GameAction.MoveAck(move.clientMoveId, answer, now()))
                    }
                }
                else -> dispatch(GameAction.MoveAck(move.clientMoveId, answer, now()))
            }
        }
    }

    private fun isPending(move: QueuedMove) = !isClosed && games.value.pending?.clientMoveId == move.clientMoveId

    // Joining and catching up.

    private fun join(attempt: Int) {
        val sentAt = clock.deviceMillis()
        val (name, payload) = if (isPlayer) {
            "game:join" to json("ref" to ref, "lastSeq" to games.value.state.seq)
        } else {
            "spectate:join" to json("ref" to ref)
        }
        // A server that has just started answers only when its games are restored.
        hub.request(name, payload, JOIN_TIMEOUT) { answer ->
            if (attempt == round && !isClosed) onJoinAnswer(attempt, answer, sentAt)
        }
    }

    private fun onJoinAnswer(attempt: Int, answer: CommandResult, sentAt: Long) {
        val state = stateOf(answer, sentAt)
        val code = (answer as? CommandResult.Failed)?.code
        when {
            state != null -> {
                dispatch(GameAction.Replace(state, GameAction.Reason.Join, now()))
                if (tellPairCap && games.value.toast == null) {
                    tellPairCap = false
                    dispatch(GameAction.ShowToast(GameToastCode.PairCap, now()))
                }
                ping()
                return
            }
            code == SocketErrorCode.NOT_FOUND || code == SocketErrorCode.FORBIDDEN -> {
                messages.trySend(GameSignal.NotFound)
                return
            }
            code == SocketErrorCode.NOT_MEMBER -> {
                messages.trySend(GameSignal.NotMember)
                return
            }
            // The connection broke: the next one joins again.
            code == CommandResult.NOT_CONNECTED -> return
        }
        if (code == SocketErrorCode.DRAINING) dispatch(GameAction.ShowToast(GameToastCode.Draining, now()))
        dispatch(GameAction.SyncFailed(now()))
        scope.launch {
            delay(JOIN_RETRY)
            val isStillNeeded = attempt == round && !isClosed && !games.value.serverError
            if (isStillNeeded && hub.status.value == RealtimeStatus.Live) join(attempt)
        }
    }

    /** One at a time. While the connection is down the next join does the same, so that is not a failure. */
    private fun sync(onDone: (Boolean) -> Unit = {}) {
        if (isSyncing || isClosed || hub.status.value != RealtimeStatus.Live) return onDone(false)
        isSyncing = true
        val sentAt = clock.deviceMillis()
        hub.request("game:sync", json("ref" to ref)) { answer ->
            isSyncing = false
            val state = stateOf(answer, sentAt)
            when {
                state != null -> dispatch(GameAction.Replace(state, GameAction.Reason.Sync, now()))
                (answer as? CommandResult.Failed)?.code != CommandResult.NOT_CONNECTED -> dispatch(GameAction.SyncFailed(now()))
            }
            onDone(state != null)
        }
    }

    private fun stateOf(answer: CommandResult, sentAt: Long): GameSnapshot? {
        val state = (answer as? CommandResult.Ok)?.payload?.child("state")?.decode(GameSnapshot.serializer()) ?: return null
        clock.seed(sentAt, clock.deviceMillis(), state.serverNow)
        return state
    }

    /** Measures the server's clock while a clock or a countdown is on the screen. */
    private fun ping() {
        pings?.cancel()
        pings = scope.launch {
            while (true) {
                if (hub.foreground.value && games.value.state.phase in TIMED) {
                    val sentAt = clock.deviceMillis()
                    hub.request("clock:ping", json("c" to sentAt)) { answer ->
                        val serverNow = (answer as? CommandResult.Ok)?.payload?.number("s")
                        if (serverNow != null) clock.ping(sentAt, clock.deviceMillis(), serverNow)
                    }
                }
                delay(PING_EVERY)
            }
        }
    }

    /** Only the running game of a player keeps the socket in the background: others get a push message instead. */
    private fun holdSocket() {
        val isRunning = isPlayer && games.value.state.phase != GameTurnPhase.Ended
        val reason = if (isRunning) RealtimeHold.Game else RealtimeHold.User
        val old = hold
        if (old?.first == reason) return
        hold = reason to hub.hold(reason)
        old?.second?.close()
    }

    private fun nextMoveId(): String {
        moveCount = (moveCount + 1) % MOVE_COUNTER_END
        val noise = random.nextLong(MOVE_NOISE_END).toString(radix = 36)
        return "${moveCount.toString(radix = 36)}-$noise".take(LONGEST_MOVE_ID)
    }

    private var moveCount = random.nextInt(MOVE_COUNTER_END)

    private inner class Listener : RealtimeHub.Listener {
        override fun onStatus(status: RealtimeStatus) = dispatch(GameAction.Connection(status, now()))

        override fun onConnected() = join(++round)

        override fun onEvent(name: String, payload: JsonObject) {
            if (name !in GameEvent.names) return
            if (name != GameEvent.RESTARTING && payload.text("ref") != ref) return
            // Known, but not readable: do not miss what it said.
            val event = GameEvent.decode(name, payload) ?: return sync()
            if (event is GameEvent.Result) {
                results.value = event
                event.ratings?.let { messages.trySend(GameSignal.Rated(it)) }
            }
            dispatch(GameAction.Event(event, now()))
        }
    }

    private companion object {
        const val JOIN_TIMEOUT = 15_000L
        const val JOIN_RETRY = 2_000L
        const val PING_EVERY = 10_000L
        const val MOVE_RETRIES = 3
        const val LONGEST_MOVE_RETRY = 1_000L
        const val LONGEST_MOVE_ID = 16
        const val MOVE_COUNTER_END = 36 * 36 * 36 * 36
        const val MOVE_NOISE_END = 36L * 36 * 36 * 36 * 36 * 36

        val TIMED = setOf(GameTurnPhase.Study, GameTurnPhase.FirstMove, GameTurnPhase.Playing)
    }
}
