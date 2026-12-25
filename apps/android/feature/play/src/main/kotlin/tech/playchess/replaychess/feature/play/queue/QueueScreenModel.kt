package tech.playchess.replaychess.feature.play.queue

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.HubRating
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.PlayHub
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.queue.OnlineQueue
import tech.playchess.replaychess.core.realtime.queue.QueueModel
import tech.playchess.replaychess.core.realtime.queue.QueueSearch
import tech.playchess.replaychess.core.realtime.queue.QueueSession
import tech.playchess.replaychess.core.realtime.queue.QueueSignal
import tech.playchess.replaychess.core.realtime.queue.QueueState
import tech.playchess.replaychess.core.realtime.queue.ratingPool
import tech.playchess.replaychess.feature.play.support.GameProblem
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.Ways
import tech.playchess.replaychess.feature.play.support.get
import tech.playchess.replaychess.feature.play.support.previewSide

/** The search itself is the [QueueSession]'s; here are the board and the people around it. */
internal data class QueueScreenState(
    val search: QueueSearch,
    val queue: QueueModel = QueueModel(),
    val me: MeUser? = null,
    /** What the hub showed a moment ago: my rating, and the position before the server names it. */
    val hub: PlayHub? = null,
    /** When the countdown of the match ends, on `SystemClock.elapsedRealtime()`. */
    val matchEndsAt: Long? = null,
) {
    /** The clock of the game; a match can have another one than the member asked for. */
    val clock: ClockPreset get() = ClockPreset.parse(queue.match?.event?.preset) ?: search.clock
    val isRated: Boolean get() = queue.match?.event?.rated ?: true
    val side: Side get() = queue.match?.event?.you ?: search.color.previewSide
    val rating: HubRating? get() = hub?.ratings?.get(search.clock.ratingPool)

    val board: BoardModel
        get() {
            val join = queue.join
            val fen = if (join != null) join.ticket.preview?.fen else hub?.pod?.fen.takeIf { search.start == OnlineStart.Legend }
            return BoardModel(fen ?: START_FEN, orientation = side)
        }
}

/** PL2 and PL3: the search for an opponent, the match and "nobody there" (docs/native/analysis/10, section 4). */
@HiltViewModel(assistedFactory = QueueScreenModel.Factory::class)
internal class QueueScreenModel @AssistedInject constructor(
    @Assisted route: AppRoute.Queue,
    private val queue: OnlineQueue,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    private val sounds: SoundPlayer,
    private val haptics: Haptics,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Queue): QueueScreenModel
    }

    private val screen = MutableStateFlow(QueueScreenState(QueueSearch(route), me = session.state.value.me?.user))
    private val keys = IntentKey()

    /** Random colours are drawn once: a repeated tap has to send the same game. */
    private var botGame: NewGame? = null
    private var running: QueueSession? = null

    val ways = Ways()
    val state: StateFlow<QueueScreenState> = screen.asStateFlow()

    init {
        sounds.prepare()
        // A link can open the search before `me` is there.
        viewModelScope.launch { session.state.collect { session -> session.me?.let { me -> screen.update { it.copy(me = me.user) } } } }
        viewModelScope.launch {
            val hub = api.cached(PlayApi.hub())?.data
            screen.update { it.copy(hub = hub) }
            val search = screen.value.search
            val position = hub?.pod?.slug?.takeIf { search.start == OnlineStart.Legend }
            val session = queue.search(search, screen.value.rating?.rating ?: HubRating().rating, position)
            running = session
            launch { session.signals.collect(::follow) }
            session.model.collect(::show)
        }
    }

    private fun show(model: QueueModel) {
        val isNewMatch = model.state == QueueState.Matched && screen.value.queue.state != QueueState.Matched
        screen.update {
            it.copy(
                queue = model,
                matchEndsAt = when {
                    model.state != QueueState.Matched -> null
                    isNewMatch -> SystemClock.elapsedRealtime() + (model.match?.remaining(clock.nowMillis()) ?: 0)
                    else -> it.matchEndsAt
                },
            )
        }
        if (isNewMatch) {
            sounds.play(SoundCue.Notify)
            haptics.perform(HapticCue.OfferReceived)
        }
    }

    private fun follow(signal: QueueSignal) = when (signal) {
        is QueueSignal.OpenGame -> ways.go(Go.Replace(AppRoute.Game(signal.ref)))
        QueueSignal.Left -> ways.go(Go.Back)
        QueueSignal.NotMember -> leaveForPaywall(session.state.value.entitlement?.paywallReason ?: PaywallReason.Expired)
        is QueueSignal.CreateBotGame -> createBotGame(signal.game)
    }

    private fun leaveForPaywall(reason: PaywallReason) {
        ways.go(Go.Back)
        ways.go(Go.Paywall(reason))
    }

    /** "Play Against Bot": the same position, colour and clock, with a bot near my rating. */
    private fun createBotGame(game: NewGame) {
        val wanted = botGame ?: game.also { botGame = it }
        viewModelScope.launch {
            try {
                val made = keys.use(wanted) { key -> api.send(PlayApi.createGame(wanted, key)) }.data
                ways.go(Go.Replace(AppRoute.Game(made.game.ref)))
            } catch (failed: ApiException) {
                val error = failed.error
                val paywall = error.paywallReason
                if (paywall != null) return@launch leaveForPaywall(paywall)
                val wait = (error.retryAfterSeconds ?: GameProblem.DEFAULT_WAIT_SECONDS) * 1_000L
                running?.botGameFailed(error.code, (clock.nowMillis() + wait).takeIf { error.code == ApiErrorCode.RATE_LIMITED })
            }
        }
    }

    // Buttons

    fun cancel() = running?.cancel() ?: ways.go(Go.Back)

    fun retry() {
        running?.retry()
    }

    fun playBot() {
        running?.playBot()
    }

    fun goToBoard() {
        running?.goToBoard()
    }

    fun returnToGame() {
        screen.value.queue.error?.gameRef?.let { ways.go(Go.Replace(AppRoute.Game(it))) }
    }

    /** Back is Cancel while a search runs; after a match the game counts, so Back opens it. */
    fun back() = when (screen.value.queue.state) {
        QueueState.Matched -> goToBoard()
        QueueState.Cancelling, QueueState.Creating -> Unit
        else -> cancel()
    }

    override fun onCleared() {
        running?.close()
    }
}
