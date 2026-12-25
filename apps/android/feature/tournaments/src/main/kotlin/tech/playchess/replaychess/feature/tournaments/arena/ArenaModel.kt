package tech.playchess.replaychess.feature.tournaments.arena

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.TournamentDetail
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.realtime.arena.ArenaEvent
import tech.playchess.replaychess.core.realtime.arena.ArenaRoom
import tech.playchess.replaychess.core.realtime.arena.Arenas
import tech.playchess.replaychess.core.realtime.arena.FindResult
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.core.realtime.arena.StandingsUpdate
import tech.playchess.replaychess.core.realtime.arena.after
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaJoining
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.InviteText
import tech.playchess.replaychess.feature.tournaments.support.JoinAnswer
import tech.playchess.replaychess.feature.tournaments.support.JoinGate
import tech.playchess.replaychess.feature.tournaments.support.Ways
import tech.playchess.replaychess.feature.tournaments.support.isOpen
import tech.playchess.replaychess.feature.tournaments.support.joinStateAt
import tech.playchess.replaychess.feature.tournaments.support.phaseAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis
import tech.playchess.replaychess.feature.tournaments.support.untilNextSecond

/**
 * TN3 and TN4: one arena before and while it runs (docs/native/analysis/10, sections 8.4 and 8.5). What is loaded here,
 * [ArenaRoom] keeps up to date. A guest can watch: without an account there is no connection, so the screen asks from time to
 * time.
 */
@HiltViewModel(assistedFactory = ArenaModel.Factory::class)
internal class ArenaModel @AssistedInject constructor(
    @Assisted route: AppRoute.Tournament,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    private val arenas: Arenas,
    private val joining: ArenaJoining,
    private val sounds: SoundPlayer,
    private val haptics: Haptics,
    realtime: Realtime,
    system: SystemStatus,
    config: AppConfig,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Tournament): ArenaModel
    }

    private val slug = route.slug
    private val own = MutableStateFlow(
        ArenaState(
            now = clock.nowMillis(),
            view = route.view ?: ArenaView.Standings,
            myRef = session.state.value.me?.user?.ref,
            gate = JoinGate.of(session.state.value),
            linkCode = route.inviteCode,
            siteOrigin = config.siteOrigin,
        ),
    )
    private var room: ArenaRoom? = null
    private var isShown = false
    private var checkedAt = 0L
    private var checking: Job? = null

    /** The person's last game in this arena. */
    private var myGame: String? = null
    private var hasLeft = false
    private var searching: Job? = null

    val ways = Ways()
    val state: StateFlow<ArenaState> = own.asStateFlow()

    init {
        viewModelScope.launch { realtime.status.collect { status -> own.update { it.copy(connection = status) } } }
        viewModelScope.launch { system.notice.collect { notice -> own.update { it.copy(system = notice) } } }
        viewModelScope.launch {
            session.state.collect { session -> own.update { it.copy(gate = JoinGate.of(session), myRef = session.me?.user?.ref) } }
        }
        viewModelScope.launch {
            // Only with an account there is a connection. After a purchase the same person comes back with other rights.
            session.state.map { it.me?.user?.ref to it.entitlement?.entitled }.distinctUntilChanged().collect { (ref, _) ->
                if (ref != null) enter(ref)
                if (isShown && own.value.phase != ArenaPhase.Loading) load()
            }
        }
        viewModelScope.launch {
            arenas.pairing(slug).collect { pairing ->
                val before = own.value.pairing.state
                own.update { it.copy(pairing = pairing) }
                pairing.gameRef?.let { myGame = it }
                if (pairing.state == PairingState.Matched && before != PairingState.Matched && isShown) {
                    sounds.play(SoundCue.Notify)
                    haptics.perform(HapticCue.OfferReceived)
                }
            }
        }
    }

    private fun enter(myRef: String) {
        if (room != null) return
        val opened = arenas.open(slug, myRef)
        room = opened
        opened.setVisible(isShown)
        viewModelScope.launch { opened.live.collect { live -> own.update { it.copy(live = live) } } }
        viewModelScope.launch { opened.events.collect(::received) }
    }

    override fun onCleared() {
        room?.close()
    }

    /** For the clocks of the top board, which run between two seconds of [ArenaState.now]. */
    fun serverNow(): Long = clock.nowMillis()

    // The screen's life

    /** While the arena is on the screen: loads it, then looks at the clock once a second. */
    suspend fun run() = coroutineScope {
        isShown = true
        hasLeft = false
        room?.setVisible(true)
        launch { load() }
        try {
            while (true) {
                tick()
                delay(untilNextSecond(clock.nowMillis()))
            }
        } finally {
            isShown = false
            room?.setVisible(false)
        }
    }

    /** The events of the room come first; this is for a lost one, and for a guest. The clocks go on while it asks. */
    private fun tick() {
        val now = clock.nowMillis()
        own.update { it.copy(now = now) }
        val state = own.value
        val card = state.card
        if (state.phase != ArenaPhase.Ready || card == null) return
        val phase = card.phaseAt(now)
        val wait = when (phase) {
            TournamentPhase.Upcoming, TournamentPhase.Lobby -> 5_000L.takeIf { card.startsMillis <= now }
            TournamentPhase.Finishing -> 10_000L
            TournamentPhase.Live -> 30_000L.takeIf { !state.isSignedIn }
            else -> null
        }
        if (wait == null || now - checkedAt < wait || checking?.isActive == true) return
        checking = viewModelScope.launch {
            reloadSnapshot()
            if (phase == TournamentPhase.Live) loadStandings()
        }
    }

    // Loading

    suspend fun load() {
        try {
            loadSnapshot(withMe = true)
            loadList()
        } catch (failed: ApiException) {
            show(failed.error)
        }
        val state = own.value
        val canJoin = state.card?.joinStateAt(state.now)?.isOpen == true && state.me?.participant != true
        if (canJoin && joining.takesUpIntent(slug)) join()
    }

    fun retry() {
        own.update { it.copy(phase = ArenaPhase.Loading) }
        viewModelScope.launch { load() }
    }

    private fun show(error: ApiError) = own.update {
        when {
            error.status == 404 || error.status == 410 -> it.copy(phase = ArenaPhase.Missing)
            it.snapshot == null -> it.copy(phase = ArenaPhase.Failed(error))
            else -> it
        }
    }

    private suspend fun loadSnapshot(withMe: Boolean) = coroutineScope {
        checkedAt = clock.nowMillis()
        val mine = async { if (withMe) loadMe() }
        val snapshot = try {
            api.send(TournamentsApi.tournament(slug, own.value.code)).data
        } catch (failed: ApiException) {
            mine.await()
            // Only a participant's own answer has the code of an arena by invitation.
            val code = own.value.code ?: InviteText.codeIn(own.value.me?.inviteUrl)
            if (failed.error.status != 404 || code == null) throw failed
            api.send(TournamentsApi.tournament(slug, code)).data
        }
        mine.await()
        val now = clock.nowMillis()
        own.update { it.copy(snapshot = snapshot, now = now) }
        when (own.value.card?.phaseAt(now)) {
            TournamentPhase.Finished -> openResults()
            TournamentPhase.Cancelled ->
                own.update { it.copy(phase = ArenaPhase.Cancelled(snapshot.tournament.cancelledReason)) }
            else -> own.update { it.copy(phase = ArenaPhase.Ready) }
        }
    }

    private suspend fun loadMe() {
        if (session.state.value !is SessionState.SignedIn) return
        try {
            val me = api.send(TournamentsApi.myState(slug)).data
            own.update { it.copy(me = me) }
        } catch (_: ApiException) {
            // The arena stands without it, and the next load asks again.
        }
    }

    /** The lobby shows the players, the arena the standings. */
    private suspend fun loadList() {
        if (own.value.phase != ArenaPhase.Ready) return
        if (own.value.stage == ArenaStage.Lobby) loadPlayers() else loadStandings()
    }

    suspend fun loadPlayers() {
        try {
            val answer = api.send(TournamentsApi.participants(slug, code = own.value.code))
            own.update { it.copy(participants = answer.data, morePlayers = answer.nextCursor, playersFailed = false) }
        } catch (_: ApiException) {
            own.update { it.copy(playersFailed = true) }
        }
    }

    suspend fun loadStandings(minVersion: Int? = null) {
        try {
            val answer = api.send(TournamentsApi.standings(slug, minVersion = minVersion, code = own.value.code)).data
            own.update { it.copy(standings = answer, standingsFailed = false) }
        } catch (_: ApiException) {
            own.update { it.copy(standingsFailed = true) }
        }
    }

    fun retryPlayers() = launched { loadPlayers() }

    fun retryStandings() = launched { loadStandings() }

    private suspend fun reloadSnapshot() {
        val before = own.value.stage
        try {
            loadSnapshot(withMe = false)
        } catch (_: ApiException) {
            return
        }
        if (own.value.stage != before) {
            loadMe()
            loadList()
        }
    }

    fun loadMore() = task(ArenaTask.LoadingMore) {
        val state = own.value
        try {
            if (state.stage == ArenaStage.Lobby) {
                val cursor = state.morePlayers ?: return@task
                val answer = api.send(TournamentsApi.participants(slug, cursor = cursor, code = state.code))
                own.update {
                    val known = it.participants.orEmpty()
                    val more = answer.data.filter { new -> known.none { old -> old.key == new.key } }
                    it.copy(participants = known + more, morePlayers = answer.nextCursor)
                }
            } else {
                val last = state.standings?.rows?.lastOrNull()?.rank ?: return@task
                val answer = api.send(TournamentsApi.standings(slug, afterRank = last, code = state.code)).data
                own.update { now ->
                    val standings = now.standings ?: return@update now
                    // Somebody may have moved from one page to the other in the meantime.
                    val more = answer.rows.filter { new -> new.rank > standings.rows.size && standings.rows.none { it.player.ref == new.player.ref } }
                    now.copy(standings = standings.copy(total = answer.total, rows = standings.rows + more))
                }
            }
        } catch (_: ApiException) {
            say("Couldn’t load more. Try again.", RcToastKind.Error)
        }
    }

    /** The search in the lobby's players, a moment after the last letter. */
    fun search(typed: String) {
        searching?.cancel()
        val text = typed.trim()
        if (text.length < 2) {
            own.update { it.copy(found = null) }
            return
        }
        searching = viewModelScope.launch {
            delay(300)
            try {
                val answer = api.send(TournamentsApi.participants(slug, search = text, code = own.value.code)).data
                own.update { it.copy(found = answer) }
            } catch (_: ApiException) {
                // The list stays, and the next letter asks again.
            }
        }
    }

    // What the room says

    private suspend fun received(event: ArenaEvent) {
        val state = own.value
        when (event) {
            is ArenaEvent.PlayerJoined -> {
                own.update { it.copy(participants = it.participants?.after(event), me = it.me?.after(event, it.myRef)) }
                editTournament { it.copy(players = event.count) }
                // On another device.
                if (event.player.ref == state.myRef && state.me?.participant != true) launched { loadMe() }
            }
            is ArenaEvent.PlayerLeft -> {
                own.update { it.copy(participants = it.participants?.after(event), me = it.me?.after(event, it.myRef, it.participants.orEmpty())) }
                editTournament { it.copy(players = event.count) }
                if (event.playerRef == state.myRef && state.me?.participant == true) launched { loadMe() }
            }
            is ArenaEvent.StandingsDelta -> when (val update = state.standings.after(event)) {
                StandingsUpdate.Ignore -> Unit
                is StandingsUpdate.Refetch -> launched {
                    loadStandings(update.minVersion)
                    loadMe()
                }
                is StandingsUpdate.Apply -> own.update { it.copy(standings = update.standings, me = it.me?.after(event, it.myRef)) }
            }
            is ArenaEvent.Started, is ArenaEvent.Updated, ArenaEvent.Unknown -> launched { reloadSnapshot() }
            is ArenaEvent.GameEnded -> if (event.gameRef == myGame) launched { loadMe() }
            is ArenaEvent.EndingSoon -> editTournament { it.copy(endsAt = isoTime(event.endsAt)) }
            is ArenaEvent.Connected -> when {
                state.phase is ArenaPhase.Failed -> launched { load() }
                state.snapshot == null -> Unit
                state.stage == ArenaStage.Lobby -> launched { catchUp() }
                state.standings != null && state.standings.version != event.standingsVersion ->
                    launched { loadStandings(event.standingsVersion) }
            }
            is ArenaEvent.OpenGame -> openGame(event.gameRef)
            is ArenaEvent.Ended -> launched {
                if (state.pairing.state == PairingState.InGame) delay(RESULTS_WAIT)
                openResults()
            }
            is ArenaEvent.Cancelled -> own.update { it.copy(phase = ArenaPhase.Cancelled(event.reason)) }
            is ArenaEvent.GameStarted -> Unit
        }
    }

    /** What the lobby missed without a connection: a start by the host, a new time, players who came and went. */
    private suspend fun catchUp() {
        val before = own.value.card?.players
        reloadSnapshot()
        if (own.value.stage == ArenaStage.Lobby && own.value.card?.players != before) {
            loadMe()
            loadPlayers()
        }
    }

    private fun editTournament(change: (TournamentDetail) -> TournamentDetail) = own.update { state ->
        state.copy(snapshot = state.snapshot?.let { it.copy(tournament = change(it.tournament)) })
    }

    private fun openResults() {
        if (hasLeft || !isShown) return
        hasLeft = true
        ways.go(Go.Replace(AppRoute.TournamentResults(slug, own.value.code.takeIf { own.value.card?.isInvite == true })))
    }

    // Buttons

    fun choose(view: ArenaView) = own.update { it.copy(view = view) }

    fun find() {
        val state = own.value
        if (state.pairingView != PairingView.Idle || !state.canFind) return
        own.update { it.copy(findProblem = null) }
        val entitlement = session.state.value.entitlement
        if (entitlement?.entitled == false) return ways.go(Go.Paywall(entitlement.paywallReason))
        haptics.perform(HapticCue.ValueStep)
        viewModelScope.launch {
            val refused = arenas.findMatch(slug) as? FindResult.Refused ?: return@launch
            if (refused.code == SocketErrorCode.NOT_MEMBER || refused.code == SocketErrorCode.PAYWALL) {
                session.refresh()
                session.state.value.entitlement?.let { ways.go(Go.Paywall(it.paywallReason)) }
                return@launch
            }
            own.update {
                it.copy(
                    findProblem = ArenaCopy.findFailed(refused.code),
                    findAgainAt = refused.retryAfterMillis?.let { wait -> clock.nowMillis() + wait } ?: it.findAgainAt,
                )
            }
            refused.gameRef?.let { arenas.openedGame(slug, it) }
        }
    }

    fun cancelSearch() {
        arenas.cancelSearch(slug)
        haptics.perform(HapticCue.ValueStep)
    }

    /** From the match card, and back to a game that is running. */
    fun openGame() {
        own.value.pairing.gameRef?.let(::openGame)
    }

    private fun openGame(ref: String) {
        arenas.openedGame(slug, ref)
        ways.go(Go.Push(AppRoute.Game(ref)))
    }

    fun dismissNotice() {
        own.update { it.copy(findProblem = null) }
        arenas.dismissBanner(slug)
    }

    fun join() = task(ArenaTask.Joining) {
        when (val answer = joining.join(slug, own.value.code, own.value.card?.cap)) {
            is JoinAnswer.Gated -> ways.go(answer.way)
            is JoinAnswer.Refused -> {
                say(answer.text, RcToastKind.Error)
                if (answer.isChanged) reloadSnapshot()
            }
            is JoinAnswer.Joined -> {
                own.update { it.copy(me = answer.joined.me) }
                editTournament { it.copy(players = answer.joined.me.of) }
                loadList()
            }
        }
    }

    fun start() = task(ArenaTask.Starting) {
        try {
            api.send(TournamentsApi.start(slug))
            reloadSnapshot()
            loadMe()
        } catch (failed: ApiException) {
            say(ArenaCopy.startFailed(failed.error), RcToastKind.Error)
            if (failed.error.status == 409) reloadSnapshot()
        }
    }

    fun end() = task(ArenaTask.Ending) {
        try {
            val ended = api.send(TournamentsApi.end(slug)).data
            editTournament { it.copy(endsAt = ended.endsAt.ifEmpty { it.endsAt }) }
            say("The arena ends when the games in progress finish.")
        } catch (failed: ApiException) {
            say(ArenaCopy.endFailed(failed.error), RcToastKind.Error)
        }
    }

    fun leave() = task(ArenaTask.Leaving) {
        try {
            api.send(TournamentsApi.leave(slug))
            say("You left the tournament")
            loadMe()
            loadPlayers()
            reloadSnapshot()
        } catch (failed: ApiException) {
            say(ArenaCopy.leaveFailed(failed.error), RcToastKind.Error)
        }
    }

    fun share() {
        own.value.inviteUrl?.let { ways.go(Go.Share(own.value.shareText, it)) }
    }

    fun report() {
        own.value.reportTarget?.let { ways.go(Go.Present(AppRoute.Report(it))) }
    }

    fun openPlayer(player: Person) {
        player.username?.let { ways.go(Go.Push(AppRoute.Player(it))) }
    }

    fun watch(gameRef: String) = ways.go(Go.Push(AppRoute.Game(gameRef)))

    fun openList() = ways.go(Go.Replace(AppRoute.Tournaments()))

    // Helpers

    private fun say(text: String, kind: RcToastKind = RcToastKind.Info) = ways.go(Go.Say(text, kind))

    private fun launched(work: suspend () -> Unit) {
        viewModelScope.launch { work() }
    }

    /** One tap at a time for each button. */
    private fun task(task: ArenaTask, work: suspend () -> Unit) {
        if (task in own.value.running) return
        own.update { it.copy(running = it.running + task) }
        viewModelScope.launch {
            try {
                work()
            } finally {
                own.update { it.copy(running = it.running - task) }
            }
        }
    }

    private companion object {
        /** The end of the person's own game is seen first. */
        const val RESULTS_WAIT = 2_000L
    }
}
