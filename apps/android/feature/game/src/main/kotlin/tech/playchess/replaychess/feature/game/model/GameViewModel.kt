package tech.playchess.replaychess.feature.game.model

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.feature.game.bot.toBotGame
import tech.playchess.replaychess.feature.game.bot.toSnapshot

/** Finds the game of a route, on the server or on this phone, and keeps it open while its screen is on the stack. */
@HiltViewModel(assistedFactory = GameViewModel.Factory::class)
internal class GameViewModel @AssistedInject constructor(
    @Assisted private val ref: String,
    private val services: GameServices,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(ref: String): GameViewModel
    }

    sealed interface Phase {
        data object Loading : Phase
        data class Open(val stage: GameStage) : Phase

        /** It does not exist, or it is somebody else's. */
        data object Missing : Phase

        /** A game that was only on this phone, and is over. */
        data object Gone : Phase
        data class NeedsMembership(val reason: PaywallReason) : Phase
        data class Failed(val error: ApiError) : Phase
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set

    /** Another try after [Phase.Failed]. */
    val isLoading: Boolean get() = isAsking
    private var isAsking by mutableStateOf(false)
    private var loading: Job? = null

    private val stage: GameStage? get() = (phase as? Phase.Open)?.stage

    init {
        load()
        viewModelScope.launch {
            services.realtime.status.filter { it == RealtimeStatus.Live }.collect {
                val open = stage
                if (open != null) open.networkReturned() else if (phase is Phase.Failed) load()
            }
        }
    }

    fun load() {
        if (stage != null || loading?.isActive == true) return
        loading = viewModelScope.launch {
            isAsking = true
            phase = if (DeviceGames.isDeviceGame(ref)) findOnPhone() else ask()
            isAsking = false
        }
    }

    private suspend fun findOnPhone(): Phase {
        val game = services.deviceGames.game(ref)?.takeIf { !it.hasEnded } ?: return Phase.Gone
        val now = steadyClock()
        val start = game.toBotGame()
        val bot = services.bots.open(start, viewModelScope, now) ?: return Phase.Gone
        val base = game.toSnapshot(services.session.state.value.me, now())
        return Phase.Open(GameStage.device(start, bot, base, positionSlug = null, now, services, viewModelScope))
    }

    private suspend fun ask(): Phase {
        val request = PlayApi.game(ref).copy(keep = true)
        return try {
            open(services.api.send(request).data)
        } catch (e: ApiException) {
            val reason = e.error.paywallReason
            // A game against the engine goes on without a connection.
            val kept = if (e.error.isTransient) services.api.cached(request)?.data?.takeIf { it.toBotGame() != null } else null
            when {
                kept != null -> open(kept)
                reason != null -> Phase.NeedsMembership(reason)
                e.error.status == 404 || e.error.status == 403 -> Phase.Missing
                else -> Phase.Failed(e.error)
            }
        }
    }

    private suspend fun open(detail: GameDetail): Phase {
        val start = detail.toBotGame()
            ?: return Phase.Open(GameStage.live(detail, services, viewModelScope, ::reopen))
        val now = steadyClock()
        // Moves that no engine can follow would leave an empty screen.
        val bot = services.bots.open(start, viewModelScope, now) ?: return Phase.Missing
        return Phase.Open(GameStage.device(start, bot, detail.snapshot, detail.positionSlug, now, services, viewModelScope))
    }

    /** The socket could not bring the game back: read it over HTTP and begin again with it. */
    private suspend fun reopen() {
        val detail = try {
            services.api.send(PlayApi.game(ref)).data
        } catch (_: ApiException) {
            return
        }
        stage?.close()
        phase = open(detail)
    }

    override fun onCleared() {
        stage?.close()
    }

    /** The server's time, but one that never jumps while the game runs. */
    private fun steadyClock(): () -> Long {
        val offset = services.clock.nowMillis() - SystemClock.elapsedRealtime()
        return { SystemClock.elapsedRealtime() + offset }
    }

    /** No answer, or one that says nothing about this game. */
    private val ApiError.isTransient: Boolean get() = isConnectionProblem || status >= 500 || status == 429
}
