package tech.playchess.replaychess.feature.tournaments.results

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.MyResults
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.TournamentResults
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.InviteText
import tech.playchess.replaychess.feature.tournaments.support.Ways

internal sealed interface ResultsPhase {
    data object Loading : ResultsPhase

    data class Failed(val error: ApiError) : ResultsPhase

    data object Missing : ResultsPhase

    data class Ready(val results: TournamentResults) : ResultsPhase
}

internal enum class ResultsPart(val title: String) { Games("Your Games"), Standings("Standings") }

internal data class TournamentResultsState(
    val phase: ResultsPhase = ResultsPhase.Loading,
    /** Null: the person did not take part. */
    val mine: MyResults? = null,
    val myRef: String? = null,
    val part: ResultsPart = ResultsPart.Games,
) {
    /** Somebody who took part and played. */
    val hasGames: Boolean get() = mine?.played == true && mine.rows.isNotEmpty()

    companion object {
        /** Second, first, third. */
        fun steps(podium: List<StandingRow>): List<StandingRow> {
            val top = podium.take(3)
            return if (top.size > 1) listOf(top[1], top[0]) + top.drop(2) else top
        }
    }
}

/** TN5: a finished arena: the podium, the person's own arena, all places (docs/native/analysis/10, section 8.6). */
@HiltViewModel(assistedFactory = TournamentResultsModel.Factory::class)
internal class TournamentResultsModel @AssistedInject constructor(
    @Assisted private val route: AppRoute.TournamentResults,
    private val api: ApiClient,
    private val session: SessionStore,
    private val realtime: Realtime,
    private val userEvents: UserEvents,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.TournamentResults): TournamentResultsModel
    }

    private val own = MutableStateFlow(TournamentResultsState(myRef = session.state.value.me?.user?.ref))
    private var loading: Job? = null

    val ways = Ways()
    val state: StateFlow<TournamentResultsState> = own.asStateFlow()

    init {
        viewModelScope.launch {
            session.state.map { it.me?.user?.ref }.distinctUntilChanged().drop(1).collect { ref ->
                own.update { it.copy(myRef = ref, mine = null) }
                load()
            }
        }
        viewModelScope.launch { followReviews() }
    }

    fun load() {
        if (loading?.isActive == true) return
        loading = viewModelScope.launch { reload() }
    }

    fun retry() {
        own.update { it.copy(phase = ResultsPhase.Loading) }
        load()
    }

    suspend fun reload() = coroutineScope {
        launch { loadMine() }
        if (own.value.phase !is ResultsPhase.Ready) {
            api.cached(TournamentsApi.results(route.slug, route.inviteCode))?.let { kept -> show(kept.data) }
        }
        try {
            show(fetch())
        } catch (failed: ApiException) {
            val error = failed.error
            when {
                error.reason == "not_finished" || error.status == 409 ->
                    ways.go(Go.Replace(AppRoute.Tournament(route.slug, inviteCode = route.inviteCode)))
                error.status == 404 || error.status == 410 -> own.update { it.copy(phase = ResultsPhase.Missing) }
                else -> own.update { if (it.phase is ResultsPhase.Ready) it else it.copy(phase = ResultsPhase.Failed(error)) }
            }
        }
    }

    private fun show(results: TournamentResults) = own.update { it.copy(phase = ResultsPhase.Ready(results)) }

    private suspend fun fetch(): TournamentResults = try {
        api.send(TournamentsApi.results(route.slug, route.inviteCode)).data
    } catch (failed: ApiException) {
        if (failed.error.status != 404 || session.state.value !is SessionState.SignedIn) throw failed
        // An arena by invitation: only a participant's own answer has its code.
        val me = api.send(TournamentsApi.myState(route.slug)).data
        val code = me.accessCode ?: InviteText.codeIn(me.inviteUrl) ?: throw failed
        api.send(TournamentsApi.results(route.slug, code)).data
    }

    private suspend fun loadMine() {
        if (session.state.value !is SessionState.SignedIn) return
        try {
            val mine = api.send(TournamentsApi.myResults(route.slug)).data
            own.update { it.copy(mine = mine) }
        } catch (_: ApiException) {
            // 404: the person did not take part.
        }
    }

    /** The reviews of the last games finish after the arena: their notes and moments come in one by one. */
    private suspend fun followReviews() {
        var hold: AutoCloseable? = null
        try {
            coroutineScope {
                launch {
                    own.map { (it.mine?.pendingAnalyses ?: 0) > 0 }.distinctUntilChanged().collect { isWaiting ->
                        hold?.close()
                        hold = if (isWaiting) realtime.hold(RealtimeHold.Review) else null
                    }
                }
                userEvents.of<UserEvent.AnalysisDone>().collect { if (hold != null) loadMine() }
            }
        } finally {
            hold?.close()
        }
    }

    // Buttons

    fun choose(part: ResultsPart) = own.update { it.copy(part = part) }

    fun reviewGames() = ways.go(Go.Push(AppRoute.Games(GamesFilter(tournament = route.slug))))

    fun openGame(ref: String) = ways.go(Go.Push(AppRoute.Review(ref)))

    fun openNext() = ways.go(Go.Push(AppRoute.Tournaments(TournamentListTab.Upcoming)))

    fun openPlayer(player: Person) {
        player.username?.let { ways.go(Go.Push(AppRoute.Player(it))) }
    }
}
