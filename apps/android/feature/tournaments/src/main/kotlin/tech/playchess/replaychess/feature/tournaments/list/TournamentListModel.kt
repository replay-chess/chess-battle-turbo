package tech.playchess.replaychess.feature.tournaments.list

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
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
import tech.playchess.replaychess.core.data.model.MyTournamentRow
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentCounts
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.tournaments.support.ArenaRow
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.InviteText
import tech.playchess.replaychess.feature.tournaments.support.Ways
import tech.playchess.replaychess.feature.tournaments.support.nextChangeAfter
import tech.playchess.replaychess.feature.tournaments.support.phaseAt

/** One tab of the list. [loadedAt]: null for the copy that the phone kept. */
internal data class ListPage(val cards: List<TournamentCard>, val cursor: String?, val loadedAt: Long?)

/** What the button of a card does. */
internal enum class ArenaAction(val title: String) {
    EnterArena("Enter Arena"),
    OpenLobby("Open Lobby"),
    Join("Join"),
    SeeResults("See Results"),
}

internal data class TournamentListState(
    /** Null until the counts say whether something is live. */
    val tab: TournamentListTab?,
    val selected: String?,
    /** Somebody opened a tournament that does not take place. */
    val showsCancelled: Boolean = false,
    val counts: TournamentCounts? = null,
    val pages: Map<TournamentListTab, ListPage> = emptyMap(),
    val mine: List<MyTournamentRow> = emptyList(),
    /** Why the tab on the screen has no list, or no fresh one. */
    val failure: ApiError? = null,
    val isLoadingMore: Boolean = false,
    val moreFailed: Boolean = false,
    /** The clock of the rows: it moves when a phase changes, not every second. */
    val now: Long,
) {
    val page: ListPage? get() = tab?.let(pages::get)
    val rows: List<ArenaRow> = if (tab == null) emptyList() else pages[tab]?.let { ArenaRow.merged(it.cards, mine, tab, now) }.orEmpty()

    /** The row shown as a card: the tapped one, else the first. */
    val open: ArenaRow? = rows.firstOrNull { it.slug == selected } ?: rows.firstOrNull()

    /** The list stands, but the last request for it failed. */
    val isStale: Boolean get() = page != null && failure != null

    fun count(tab: TournamentListTab): Int = when (tab) {
        TournamentListTab.Live -> counts?.live
        TournamentListTab.Upcoming -> counts?.upcoming
        TournamentListTab.Finished -> counts?.finished
    } ?: 0

    fun action(row: ArenaRow): ArenaAction? = when (row.card.phaseAt(now)) {
        TournamentPhase.Live, TournamentPhase.Finishing -> ArenaAction.EnterArena
        TournamentPhase.Lobby -> ArenaAction.OpenLobby
        TournamentPhase.Upcoming -> if (row.isMine) ArenaAction.OpenLobby else ArenaAction.Join
        TournamentPhase.Finished -> ArenaAction.SeeResults
        TournamentPhase.Cancelled, TournamentPhase.Unknown -> null
    }
}

/** TN1: live, upcoming and finished arenas (docs/native/analysis/10, section 8.2). It opens without an account. */
@HiltViewModel(assistedFactory = TournamentListModel.Factory::class)
internal class TournamentListModel @AssistedInject constructor(
    @Assisted route: AppRoute.Tournaments,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    private val router: RouteParser,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Tournaments): TournamentListModel
    }

    private val own = MutableStateFlow(
        TournamentListState(route.tab, route.selected, showsCancelled = route.cancelled != null, now = clock.nowMillis()),
    )
    private var loading: Job? = null

    val ways = Ways()
    val state: StateFlow<TournamentListState> = own.asStateFlow()

    init {
        // The marks belong to a person, and the list opens without one.
        viewModelScope.launch {
            session.state.map { it.me?.user?.ref }.distinctUntilChanged().drop(1).collect { ref ->
                if (ref == null) own.update { it.copy(mine = emptyList()) } else loadMine()
            }
        }
    }

    // Loading

    /** When the screen comes to the front. A list younger than half a minute stays, unless the person joined or left an arena. */
    fun load() {
        own.update { it.copy(now = clock.nowMillis()) }
        if (loading?.isActive == true) return
        loading = viewModelScope.launch {
            if (own.value.failure != null || !isFresh(own.value.page)) return@launch reload()
            val before = own.value.mine
            loadMine()
            val tab = own.value.tab
            if (tab != null && own.value.mine.map { it.slug } != before.map { it.slug }) fetch(tab)
        }
    }

    fun retry() {
        own.update { it.copy(failure = null) }
        refresh()
    }

    private fun refresh() {
        loading?.cancel()
        loading = viewModelScope.launch { reload() }
    }

    private fun isFresh(page: ListPage?): Boolean = page?.loadedAt != null && clock.nowMillis() - page.loadedAt < FRESH_FOR

    suspend fun reload() = coroutineScope {
        launch { loadMine() }
        val tab = own.value.tab
        if (tab != null) return@coroutineScope fetch(tab)
        // The first answer has all three counts, so it also says which tab to open.
        fetch(TournamentListTab.Live)
        val counts = own.value.counts
        if (own.value.tab == null && counts != null) {
            val first = if (counts.live > 0) TournamentListTab.Live else TournamentListTab.Upcoming
            own.update { it.copy(tab = first) }
            if (!isFresh(own.value.page)) fetch(first)
        }
    }

    fun choose(tab: TournamentListTab) {
        if (tab == own.value.tab) return
        own.update { it.copy(tab = tab, selected = null, moreFailed = false, failure = null, now = clock.nowMillis()) }
        if (!isFresh(own.value.page)) viewModelScope.launch { fetch(tab) }
    }

    private suspend fun fetch(tab: TournamentListTab) {
        if (tab !in own.value.pages) {
            api.cached(TournamentsApi.list(tab))?.data?.let { kept ->
                own.update { it.copy(pages = it.pages + (tab to ListPage(kept.items, null, null)), counts = it.counts ?: kept.counts) }
            }
        }
        try {
            val answer = api.send(TournamentsApi.list(tab))
            val now = clock.nowMillis()
            own.update {
                it.copy(
                    pages = it.pages + (tab to ListPage(answer.data.items, answer.nextCursor, now)),
                    counts = answer.data.counts ?: it.counts,
                    failure = if (it.tab == null || it.tab == tab) null else it.failure,
                    now = now,
                )
            }
        } catch (failed: ApiException) {
            own.update { if (it.tab == null || it.tab == tab) it.copy(failure = failed.error) else it }
        }
    }

    /** Without it the list only lacks its marks. */
    private suspend fun loadMine() {
        if (session.state.value !is SessionState.SignedIn) return
        try {
            val mine = api.send(TournamentsApi.mine()).data.items
            own.update { it.copy(mine = mine) }
        } catch (_: ApiException) {
            // The next load asks again.
        }
    }

    fun loadMore() {
        val tab = own.value.tab ?: return
        val cursor = own.value.page?.cursor ?: return
        if (own.value.isLoadingMore) return
        own.update { it.copy(isLoadingMore = true, moreFailed = false) }
        viewModelScope.launch {
            try {
                val answer = api.send(TournamentsApi.list(tab, cursor))
                own.update { state ->
                    val page = state.pages.getValue(tab)
                    val more = answer.data.items.filter { card -> page.cards.none { it.slug == card.slug } }
                    state.copy(pages = state.pages + (tab to page.copy(cards = page.cards + more, cursor = answer.nextCursor)))
                }
            } catch (_: ApiException) {
                own.update { it.copy(moreFailed = true) }
            } finally {
                own.update { it.copy(isLoadingMore = false) }
            }
        }
    }

    /**
     * Until an arena on the screen changes its phase, and a moment longer: then the server has done it too. The screen starts it
     * again whenever [TournamentListState.now] moves.
     */
    suspend fun followPhases() {
        val next = own.value.rows.mapNotNull { it.card.nextChangeAfter(own.value.now) }.minOrNull() ?: return
        delay(maxOf(1_000, next - clock.nowMillis() + SERVER_NEEDS))
        own.update { it.copy(now = clock.nowMillis()) }
        refresh()
    }

    // Buttons

    fun select(row: ArenaRow) = own.update { it.copy(selected = row.slug) }

    fun open(row: ArenaRow) {
        val route = when (own.value.action(row)) {
            ArenaAction.EnterArena, ArenaAction.OpenLobby -> AppRoute.Tournament(row.slug)
            ArenaAction.Join -> AppRoute.TournamentJoin(row.slug)
            ArenaAction.SeeResults -> AppRoute.TournamentResults(row.slug)
            null -> return
        }
        ways.go(Go.Push(route))
    }

    fun watchTopBoard(row: ArenaRow) = ways.go(Go.Push(AppRoute.Tournament(row.slug, ArenaView.Board)))

    /** Null when [typed] is not an invitation. */
    fun inviteRoute(typed: String): AppRoute? = InviteText.route(typed, router)

    fun openInvite(route: AppRoute) = ways.go(Go.Push(route))

    private companion object {
        const val FRESH_FOR = 30_000L
        const val SERVER_NEEDS = 3_000L
    }
}
