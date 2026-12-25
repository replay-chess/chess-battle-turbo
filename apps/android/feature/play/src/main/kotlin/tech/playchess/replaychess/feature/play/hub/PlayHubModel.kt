package tech.playchess.replaychess.feature.play.hub

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import java.io.IOException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.NewChallenge
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.PlayHub
import tech.playchess.replaychess.core.data.model.PlayPreferences
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.TournamentList
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.route.WebRef
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.Ways
import tech.playchess.replaychess.feature.play.support.isDailyLimit
import tech.playchess.replaychess.feature.play.support.seconds

/** PL1: what to play, against whom, how long (docs/native/analysis/10, section 2). */
@HiltViewModel(assistedFactory = PlayHubModel.Factory::class)
internal class PlayHubModel @AssistedInject constructor(
    @Assisted private val setup: PlaySetup,
    private val api: ApiClient,
    private val session: SessionStore,
    private val prefs: PreferencesStore,
    private val realtime: Realtime,
    private val system: SystemStatus,
    private val clock: ServerClock,
    private val analytics: Analytics,
    private val deviceGames: DeviceGames,
    private val links: ChallengeLinks,
    userEvents: UserEvents,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(setup: PlaySetup): PlayHubModel
    }

    private val facts = MutableStateFlow(HubFacts(choices = HubChoices.of(setup, prefs.preferences.value.play)))
    private val keys = IntentKey()
    private var loading: Job? = null

    val query = TextFieldState()
    val ways = Ways()

    val state: StateFlow<HubState> = combine(
        facts,
        session.state,
        prefs.preferences.map { it.play }.distinctUntilChanged(),
        realtime.status,
        system.notice,
    ) { facts, session, prefs, status, notice -> stateOf(facts, session, prefs, status, notice) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, now())

    private fun stateOf(
        facts: HubFacts,
        session: SessionState,
        prefs: PlayPreferences,
        status: RealtimeStatus,
        notice: SystemNotice?,
    ) = HubState(facts, session.me, prefs, status == RealtimeStatus.Offline, notice)

    /** Without waiting for [state]: what a tap counts with. */
    private fun now(): HubState {
        val current = facts.value.copy(query = query.text.toString())
        return stateOf(current, session.state.value, prefs.preferences.value.play, realtime.status.value, system.notice.value)
    }

    init {
        viewModelScope.launch {
            snapshotFlow { query.text.toString() }.collect { text -> facts.update { it.copy(query = text) } }
        }
        // `me` arrives, or the membership changes.
        viewModelScope.launch {
            session.state.map { it.me?.entitlement?.entitled }.distinctUntilChanged().drop(1).collect { load() }
        }
        // Keeps "You have a game in progress" true: a game can begin or end on another device.
        viewModelScope.launch {
            merge(
                realtime.events("games:changed"),
                realtime.events("challenge:accepted"),
                realtime.events("queue:matched"),
                userEvents.resync,
            ).collect { load() }
        }
    }

    // Loading

    /** When the screen appears, and again whenever the answer may have changed. */
    fun load() {
        loading?.cancel()
        loading = viewModelScope.launch {
            launch { lookForTournaments() }
            val opening = launch { loadOpening() }
            val member = session.state.value.me?.entitlement?.entitled
            if (member == true) facts.update { it.copy(refused = null) }
            if (member != true) {
                opening.join()
                // `me` may still be on its way: this runs again when it is there.
                if (member == false) showWithoutMembership()
                return@launch
            }
            if (facts.value.hub == null && openingWanted == null) api.cached(PlayApi.hub())?.let { show(it.data) }
            try {
                val hub = api.send(PlayApi.hub()).data
                // The game would begin somewhere else as long as the wanted opening is not there.
                opening.join()
                show(hub)
            } catch (failed: ApiException) {
                val reason = failed.error.paywallReason
                if (reason != null) {
                    facts.update { it.copy(refused = reason) }
                    showWithoutMembership()
                } else {
                    facts.update { if (it.hub == null) it.copy(phase = HubPhase.Failed(failed.error)) else it }
                }
            }
        }
    }

    fun retry() {
        facts.update { it.copy(phase = HubPhase.Loading) }
        load()
    }

    private suspend fun showWithoutMembership() {
        val game = deviceGames.unfinished()
        facts.update { it.copy(deviceGame = game, liveGame = null, phase = HubPhase.Ready) }
    }

    private fun show(hub: PlayHub) = facts.update {
        it.copy(hub = hub, liveGame = hub.liveGame?.let { game -> HubLiveGame(game.ref, game.opponentName) }, phase = HubPhase.Ready)
    }

    /** "Tournaments" is there when there is something behind it: a running, a coming or a finished arena. */
    private suspend fun lookForTournaments() {
        val request = TournamentsApi.list(TournamentListTab.Live)
        if (!facts.value.hasTournaments) api.cached(request)?.let { count(it.data) }
        try {
            count(api.send(request).data)
        } catch (_: ApiException) {
            // The tab stays as it is.
        }
    }

    private fun count(list: TournamentList) {
        val counts = list.counts ?: return
        facts.update { it.copy(hasTournaments = counts.live + counts.upcoming + counts.finished > 0) }
    }

    private var openingWanted = setup.opening

    /** "Play This Opening". A link names it by its reference, and the catalogue is ordered by slugs. */
    private suspend fun loadOpening() {
        val wanted = openingWanted ?: return
        val version = session.state.value.me?.catalogVersion
        val opening: OpeningDetail? = try {
            val slug = if (WebRef.isRef(wanted)) {
                coroutineScope {
                    FAMILIES.map { family -> async { api.send(CatalogApi.openingIndex(family, version)).data.rows } }
                        .awaitAll().flatten().firstOrNull { it.ref == wanted }?.slug
                }
            } else {
                wanted
            }
            slug?.let { api.send(CatalogApi.opening(it, version)).data }
        } catch (failed: ApiException) {
            // Without a connection it is tried again; an opening that does not exist is not.
            if (failed.error.isConnectionProblem) return
            null
        }
        openingWanted = null
        facts.update { it.copy(opening = opening) }
    }

    /** Runs while the banner of a live game is on the screen: the game may end on another device. */
    suspend fun recheckLiveGame() {
        while (true) {
            delay(RECHECK_MILLIS)
            load()
        }
    }

    // Choices

    /** One choice: it shows at once and is remembered in the preferences where the web remembers it. */
    private fun choose(remember: ((PlayPreferences) -> PlayPreferences)? = null, change: (HubChoices) -> HubChoices) {
        if (facts.value.isCreating) return
        facts.update { it.copy(choices = change(it.choices)) }
        if (facts.value.failure != HubFailure.DailyCap || now().selection.tab != PlayTab.Friend) facts.update { it.copy(failure = null) }
        if (remember != null) prefs.update { it.copy(play = remember(it.play)) }
    }

    fun chooseTab(tab: PlayTab) {
        val before = now().selection.tab
        if (before == tab) return
        analytics.track("play_tab_changed", mapOf("from" to before.key, "to" to tab.key))
        choose({ it.copy(lastTab = tab.key) }) { it.copy(tab = tab) }
    }

    fun choosePosition(slug: String) = choose { it.copy(position = slug) }

    fun chooseClock(clock: ClockPreset) = choose({ it.copy(tc = clock.key) }) { it.copy(clock = clock) }

    fun chooseStrength(strength: Int) = choose({ it.copy(botStrength = strength) }) { it.copy(strength = strength) }

    fun chooseFriendStart(start: FriendStart) = choose({ it.copy(friendStart = start.key) }) { it.copy(friendStart = start) }

    fun chooseRated(rated: Boolean) = choose({ it.copy(friendRated = rated) }) { it.copy(friendRated = rated) }

    fun chooseOnlineStart(start: OnlineStart) = choose({ it.copy(onlinePosition = start.key) }) { it.copy(onlineStart = start) }

    /** The colour of the Legend and Friend tabs is for this game only. */
    fun chooseColor(color: ColorChoice) {
        val tab = now().selection.tab
        val remember: ((PlayPreferences) -> PlayPreferences)? = when (tab) {
            PlayTab.Bot -> { it -> it.copy(colorBot = color.key) }
            PlayTab.Online -> { it -> it.copy(colorOnline = color.key) }
            PlayTab.Legend, PlayTab.Friend -> null
        }
        choose(remember) { it.copy(colors = it.colors + (tab to color)) }
    }

    fun forgetOpening() = facts.update { it.copy(opening = null) }

    fun clearSearch() = query.clearText()

    // Playing

    fun play() {
        val state = now()
        if (!state.canPlay || state.facts.isCreating || state.gate != null) return
        facts.update { it.copy(failure = null) }
        val selection = state.selection
        analytics.track(
            "play_cta_clicked",
            mapOf("tab" to selection.tab.key, "tc" to state.clock.key, "color" to selection.color.key),
        )
        when (selection.tab) {
            PlayTab.Online -> ways.go(Go.Push(selection.queue))
            PlayTab.Legend -> {
                val slug = selection.position?.slug ?: return
                if (state.isPractice) {
                    ways.go(Go.Push(AppRoute.LegendGame(slug, LegendEntry.PlayHub, selection.color)))
                } else {
                    selection.newPositionGame?.let(::createGame)
                }
            }
            PlayTab.Bot ->
                if (state.isMember) createGame(selection.newBotGame(state.facts.opening?.ref)) else playOnDevice(selection, state.facts.opening)
            PlayTab.Friend -> createChallenge(selection.newChallenge(state.hub?.ratedSlugs.orEmpty()), selection.opponent)
        }
    }

    private fun createGame(game: NewGame) = create {
        val made = keys.use(game) { key -> api.send(PlayApi.createGame(game, key)) }.data
        ways.go(Go.Push(AppRoute.Game(made.game.ref)))
    }

    private fun createChallenge(challenge: NewChallenge, opponent: String?) = create {
        val made = keys.use(challenge) { key -> api.send(PlayApi.createChallenge(challenge, key)) }.data
        links.remember(made, opponent)
        ways.go(Go.Push(AppRoute.ChallengeShare(made.code)))
    }

    private fun playOnDevice(selection: HubSelection, opening: OpeningDetail?) {
        facts.update { it.copy(isCreating = true) }
        viewModelScope.launch {
            try {
                val game = deviceGames.start(opening?.fen ?: START_FEN, selection.drawnSide(), selection.strength, selection.clock.seconds)
                ways.go(Go.Push(AppRoute.Game(game.ref)))
            } catch (_: IOException) {
                facts.update { it.copy(failure = HubFailure.Error(HubCopy.DEVICE_GAME_FAILED)) }
            } finally {
                facts.update { it.copy(isCreating = false) }
            }
        }
    }

    private fun create(work: suspend () -> Unit) {
        facts.update { it.copy(isCreating = true) }
        viewModelScope.launch {
            try {
                work()
            } catch (failed: ApiException) {
                failed(failed.error)
            } finally {
                facts.update { it.copy(isCreating = false) }
            }
        }
    }

    private fun failed(error: ApiError) {
        analytics.track("play_create_failed", mapOf("tab" to now().selection.tab.key, "code" to error.code))
        val gameRef = error.detail("gameRef")
        val paywall = error.paywallReason
        when {
            error.reason == "already_in_game" && gameRef != null -> {
                facts.update { it.copy(liveGame = HubLiveGame(gameRef, null)) }
                load()
            }
            paywall != null -> {
                facts.update { it.copy(refused = paywall) }
                viewModelScope.launch { showWithoutMembership() }
            }
            error.status == NOT_FOUND -> {
                facts.update { it.copy(failure = HubFailure.Gone, choices = it.choices.copy(position = null)) }
                load()
            }
            error.isDailyLimit -> facts.update { it.copy(failure = HubFailure.DailyCap) }
            error.status == TOO_MANY -> pause((error.retryAfterSeconds ?: DEFAULT_WAIT_SECONDS) * 1_000L)
            else -> facts.update { it.copy(failure = HubFailure.Error(HubCopy.createError(error))) }
        }
    }

    private fun pause(millis: Long) {
        val failure = HubFailure.Wait(clock.nowMillis() + millis)
        facts.update { it.copy(failure = failure) }
        viewModelScope.launch {
            delay(maxOf(1_000, millis))
            facts.update { if (it.failure == failure) it.copy(failure = null) else it }
        }
    }

    // Elsewhere

    fun openLiveGame() {
        facts.value.liveGame?.let { ways.go(Go.Push(AppRoute.Game(it.ref))) }
    }

    fun openDeviceGame() {
        facts.value.deviceGame?.let { ways.go(Go.Push(AppRoute.Game(it.ref))) }
    }

    fun openTournaments() = ways.go(Go.Push(AppRoute.Tournaments()))

    fun openLegends() = ways.go(Go.Tab(AppTab.Learn))

    fun openPaywall() {
        now().gate?.let { ways.go(Go.Paywall(it)) }
    }

    private companion object {
        const val RECHECK_MILLIS = 15_000L
        const val DEFAULT_WAIT_SECONDS = 30
        const val NOT_FOUND = 404
        const val TOO_MANY = 429
        val FAMILIES = listOf("a", "b", "c", "d", "e")
    }
}
