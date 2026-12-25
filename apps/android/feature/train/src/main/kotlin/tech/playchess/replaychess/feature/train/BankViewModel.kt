package tech.playchess.replaychess.feature.train

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.api.metaAs
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.BankMeta
import tech.playchess.replaychess.core.data.model.BankPage
import tech.playchess.replaychess.core.data.model.BankRow
import tech.playchess.replaychess.core.data.model.BankState
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankView
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents

/** What the person chose above the list. */
@Immutable
internal data class BankChoice(
    val tab: BankView = BankView.All,
    val filter: BankFilter = BankFilter(),
    /** "All caught up" makes room for the list. */
    val hasChosen: Boolean = false,
)

/** The pages after the first one. */
@Immutable
internal data class BankTail(
    val rows: List<BankRow> = emptyList(),
    val cursor: String? = null,
    val isLoading: Boolean = false,
    val hasFailed: Boolean = false,
)

/** The bank as it is on the screen. */
@Immutable
internal data class BankUi(
    /** Everything, or its first page when the bank is large. */
    val whole: LoadState<BankPage> = LoadState(),
    /** A large bank is filtered by the server. */
    val part: LoadState<BankPage> = LoadState(),
    val choice: BankChoice = BankChoice(),
    val tail: BankTail = BankTail(),
    val removed: Set<String> = emptySet(),
) {
    val tab: BankView get() = choice.tab
    val filter: BankFilter get() = choice.filter

    /** The counts, the filters and what comes next. */
    val page: BankPage? = whole.value?.let { BankRules.without(removed, it) }

    val isWhole: Boolean = whole.response?.metaAs<BankMeta>()?.complete == true || (tab == BankView.All && filter.isEmpty)
    val isLoadingPart: Boolean get() = !isWhole && part.isLoading

    /** Rows that pass the filters, on both tabs. */
    val pool: List<BankRow> = run {
        val first = (if (isWhole) whole.value else part.value ?: whole.value)?.rows.orEmpty()
        (first + tail.rows).filter { it.cardRef !in removed && filter.matches(it) }
    }
    val sections: List<BankSection> =
        page?.let { BankRules.sections(pool, tab, it.counts, isFiltered = !filter.isEmpty) }.orEmpty()

    /** Under the due list: what comes later. */
    val later: List<BankRow> = if (tab == BankView.Due && filter.isEmpty) pool.filter { !it.isDue } else emptyList()
    val button: BankButton? = page?.let { BankRules.button(it, pool, tab, filter) }
    val isCaughtUp: Boolean get() = page?.state == BankState.CaughtUp && !choice.hasChosen
    private val dueCount = pool.count { it.isDue }

    /** How many the filters leave; null when only the server knows. */
    val matching: Int? get() = if (tail.cursor != null) null else if (tab == BankView.Due) dueCount else pool.size

    /** The number on a tab; null when only the server knows. */
    fun count(of: BankView): Int? {
        val counts = page?.counts ?: return null
        return when {
            filter.isEmpty -> if (of == BankView.Due) counts.dueRaw else counts.all
            tail.cursor != null -> null
            of == BankView.Due -> dueCount
            else -> pool.size
        }
    }

    val total: String
        get() {
            val counts = page?.counts ?: return ""
            if (tab == BankView.Due) return "${if (filter.isEmpty) counts.dueRaw else dueCount} due"
            return if (filter.isEmpty) "${counts.all} in bank" else "${pool.size}${if (tail.cursor == null) "" else "+"} in bank"
        }
}

internal sealed interface BankNews {
    data class Removed(val row: BankRow) : BankNews

    data object NotRemoved : BankNews

    data class Failed(val text: String) : BankNews
}

/** Every position from the member's own games that they got wrong, on a schedule (07 section 5). */
@HiltViewModel(assistedFactory = BankViewModel.Factory::class)
internal class BankViewModel @AssistedInject constructor(
    @Assisted route: AppRoute.MistakeBank,
    private val api: ApiClient,
    private val session: SessionStore,
    private val analytics: Analytics,
    private val clock: ServerClock,
    val starter: SessionStarter,
    events: UserEvents,
    /** A removal goes on when the screen is closed. */
    @AppScope private val appScope: CoroutineScope,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.MistakeBank): BankViewModel
    }

    private val choice = MutableStateFlow(
        BankChoice(route.view ?: BankView.All, route.filter, hasChosen = route.view != null || !route.filter.isEmpty),
    )
    val whole = ScreenLoad(api, viewModelScope) { TrainApi.bank() }
    private val part = ScreenLoad(api, viewModelScope) { TrainApi.bank(choice.value.tab, choice.value.filter) }
    private val tail = MutableStateFlow(BankTail())
    private val removed = MutableStateFlow(emptySet<String>())
    private val removals = HashMap<String, Job>()
    private var released: String? = null
    private val untold = Channel<BankNews>(Channel.BUFFERED)
    val news: Flow<BankNews> = untold.receiveAsFlow()

    val ui: StateFlow<BankUi> = combine(whole.state, part.state, choice, tail, removed, ::BankUi)
        .stateIn(viewModelScope, SharingStarted.Eagerly, BankUi(choice = choice.value))

    init {
        analytics.track("bank_viewed")
        viewModelScope.launch {
            events.events.collect {
                if (it is UserEvent.BankDueChanged || it is UserEvent.MistakesAdded || it is UserEvent.AnalysisBatch) whole.changed()
            }
        }
        viewModelScope.launch { events.resync.collect { whole.changed() } }
        // A new first page: the later pages start again.
        viewModelScope.launch { whole.state.mapNotNull { it.response }.distinctUntilChanged().collect { loadPart() } }
    }

    // Choosing

    fun choose(tab: BankView) {
        if (tab != choice.value.tab || !choice.value.hasChosen) chose { it.copy(tab = tab) }
    }

    fun choose(filter: BankFilter) {
        if (filter == choice.value.filter) return
        analytics.track("bank_filter_applied", mapOf("filters" to filter.count))
        chose { it.copy(filter = filter) }
    }

    private fun chose(change: (BankChoice) -> BankChoice) {
        choice.update { change(it).copy(hasChosen = true) }
        viewModelScope.launch { loadPart() }
    }

    /** `ui` runs behind this: ask the sources. */
    private val now: BankUi get() = BankUi(whole.state.value, part.state.value, choice.value, tail.value, removed.value)

    private suspend fun loadPart() {
        tail.value = BankTail()
        val asked = choice.value
        if (!now.isWhole) part.load(fresh = true)
        if (asked != choice.value) return
        val response = if (now.isWhole) whole.state.value.response else part.state.value.response
        tail.value = BankTail(cursor = response?.nextCursor)
    }

    // Loading

    suspend fun refresh() {
        whole.load(fresh = true)
        loadPart()
        try {
            val badges = api.send(MeApi.badges()).data
            session.editBadges { badges }
        } catch (_: ApiException) {
            // The counts of before stay.
        }
    }

    /** The last rows came into view. */
    fun loadMore() {
        val cursor = tail.value.cursor ?: return
        if (tail.value.isLoading) return
        val asked = choice.value
        tail.update { it.copy(isLoading = true, hasFailed = false) }
        viewModelScope.launch {
            try {
                val answer = api.send(TrainApi.bankNext(cursor, asked.tab, asked.filter))
                if (tail.value.cursor != cursor) return@launch
                val first = (if (now.isWhole) whole.state.value.value else part.state.value.value)?.rows.orEmpty()
                val known = (first + tail.value.rows).mapTo(HashSet()) { it.cardRef }
                tail.update { it.copy(rows = it.rows + answer.data.rows.filter { row -> known.add(row.cardRef) }, cursor = answer.nextCursor) }
            } catch (_: ApiException) {
                // The next time the end of the list comes into view it is asked again; until then there is a button.
                if (tail.value.cursor == cursor) tail.update { it.copy(hasFailed = true) }
            } finally {
                if (tail.value.cursor == cursor || choice.value == asked) tail.update { it.copy(isLoading = false) }
            }
        }
    }

    /** New cards are released at a fixed time: as long as the screen is in view. */
    suspend fun watchTheClock() = whole.state.map { it.value?.nextBatch?.at }.distinctUntilChanged().collect { at ->
        val left = (at?.isoMillis() ?: return@collect) - clock.nowMillis()
        if (at == released || left > DAY_MILLIS) return@collect
        delay(left.coerceAtLeast(0) + 500)
        released = at
        refresh()
    }

    // Taking a card out

    /** The row goes at once; the server hears of it when the time for "Undo" is over, or when the screen goes away (07 section 5.6). */
    fun remove(row: BankRow) {
        removed.update { it + row.cardRef }
        removals[row.cardRef] = viewModelScope.launch {
            delay(UNDO_MILLIS)
            confirm(row.cardRef)
        }
        untold.trySend(BankNews.Removed(row))
    }

    fun undo(row: BankRow) {
        val job = removals.remove(row.cardRef) ?: return
        job.cancel()
        removed.update { it - row.cardRef }
        analytics.track("bank_card_removed", mapOf("undo" to true))
    }

    /** True when something was still open. */
    fun confirmAll(): Boolean {
        val open = removals.toMap()
        open.forEach { (ref, job) ->
            job.cancel()
            confirm(ref)
        }
        return open.isNotEmpty()
    }

    private fun confirm(ref: String) {
        if (removals.remove(ref) == null) return
        appScope.launch {
            try {
                api.send(TrainApi.removeCard(ref))
                analytics.track("bank_card_removed", mapOf("undo" to false))
                // Else the copy on the phone shows the row again the next time the bank is opened.
                refreshCopy()
            } catch (e: ApiException) {
                // Gone already is as good as removed.
                if (e.error.code == ApiErrorCode.NOT_FOUND) return@launch
                removed.update { it - ref }
                untold.trySend(BankNews.NotRemoved)
            }
        }
    }

    private suspend fun refreshCopy() {
        try {
            api.send(TrainApi.bank())
        } catch (_: ApiException) {
            // The next visit asks anyway.
        }
    }

    // Starting

    /** The session to open. */
    suspend fun start(button: BankButton): String? = when (button) {
        is BankButton.Resume -> button.ref
        is BankButton.Start -> create(NewSession.Bank(SessionSource.Bank, filter = button.filter, practice = button.isPractice))
    }

    suspend fun solve(row: BankRow): String? {
        analytics.track("bank_solve_one_clicked", mapOf("mastery" to row.mastery))
        return create(NewSession.Bank(SessionSource.SolveOne, cardRefs = listOf(row.cardRef)))
    }

    private suspend fun create(body: NewSession): String? = starter.start(
        body,
        onPaywall = { viewModelScope.launch { whole.load(fresh = true) } },
        say = { untold.trySend(BankNews.Failed(it)) },
    )?.ref

    fun seesInGame() = analytics.track("bank_see_in_game_clicked")

    private companion object {
        const val UNDO_MILLIS = 6_000L
        const val DAY_MILLIS = 86_400_000L
    }
}
