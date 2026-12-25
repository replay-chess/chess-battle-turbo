package tech.playchess.replaychess.feature.review.archive

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.LinkedAccountsApi
import tech.playchess.replaychess.core.data.api.metaAs
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.GameCounts
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.GamesMeta
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.ImportStatus
import tech.playchess.replaychess.core.data.route.GameSource
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.GameNews
import tech.playchess.replaychess.feature.review.shared.has
import tech.playchess.replaychess.feature.review.shared.paywallReason

/** My Games: pages, filters, and what changes while the screen is open. */
@HiltViewModel(assistedFactory = ArchiveModel.Factory::class)
internal class ArchiveModel @AssistedInject constructor(
    @Assisted start: GamesFilter,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    news: GameNews,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data object Ready : Phase

        data class Failed(val error: ApiError) : Phase

        /** No membership, and the server lets this person read nothing. */
        data class Locked(val reason: PaywallReason) : Phase
    }

    enum class More { None, Idle, Loading, Failed }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    var rows: List<GameRow> by mutableStateOf(emptyList())
        private set
    var more: More by mutableStateOf(More.None)
        private set
    var counts: GameCounts? by mutableStateOf(null)
        private set

    /** The rows on the screen belong to the filter before. */
    var isChanging: Boolean by mutableStateOf(false)
        private set

    /** The rows are from the last visit; the server could not be asked. */
    var isStale: Boolean by mutableStateOf(false)
        private set

    /** The person pulled the list down. */
    var isRefreshing: Boolean by mutableStateOf(false)
        private set
    var filter: GamesFilter by mutableStateOf(start)
        private set
    var importing: ImportRun? by mutableStateOf(null)
        private set
    var linked: Set<AccountProvider> by mutableStateOf(emptySet())
        private set
    val search = TextFieldState(start.query.orEmpty())

    private var cursor: String? = null
    private var pages = 0
    private var loadedAt = 0L
    private var load: Job? = null
    private var refetch: Job? = null
    private var needsRefetch = false

    val canImport: Boolean get() = session.state.value.has("import-v3")

    init {
        load(first(filter), showsKept = true)
        viewModelScope.launch { news.events.collect(::take) }
        viewModelScope.launch { news.resync.collect { refetchSoon() } }
        viewModelScope.launch {
            snapshotFlow { search.text.toString() }.drop(1).collectLatest { text ->
                val query = searchOf(text)
                if (query == filter.query) return@collectLatest
                // Typing waits for a pause; an empty field counts at once.
                if (text.isNotEmpty()) delay(TYPING_MILLIS)
                apply(filter.copy(query = query))
            }
        }
        if (canImport) loadImports()
    }

    // Loading

    private fun first(filter: GamesFilter) = GamesApi.mine(filter.asked()).copy(keep = filter == GamesFilter())

    private fun load(request: ApiRequest<List<GameRow>>, showsKept: Boolean = false) {
        load?.cancel()
        load = viewModelScope.launch {
            if (showsKept) api.cached(request)?.let(::show)
            try {
                show(api.send(request))
            } catch (e: ApiException) {
                failed(e.error)
            }
            isChanging = false
        }
    }

    fun retry() {
        if (phase is Phase.Failed) phase = Phase.Loading
        load(first(filter))
    }

    /** The screen is in front again: what is older than a minute is asked for again. */
    fun shown() {
        if (pages > 0 && clock.nowMillis() - loadedAt >= FRESH_MILLIS) viewModelScope.launch { refresh() }
    }

    fun pulled() {
        if (isRefreshing) return
        isRefreshing = true
        viewModelScope.launch {
            refresh()
            isRefreshing = false
        }
    }

    fun tryAgain() {
        viewModelScope.launch { refresh() }
    }

    private suspend fun refresh() {
        val asked = filter
        try {
            val page = api.send(first(asked))
            if (asked == filter) merge(page)
        } catch (_: ApiException) {
            isStale = rows.isNotEmpty()
        }
    }

    private fun failed(error: ApiError) {
        val reason = error.paywallReason
        when {
            reason != null -> phase = Phase.Locked(reason)
            phase == Phase.Ready && !isChanging -> isStale = true
            else -> {
                rows = emptyList()
                phase = Phase.Failed(error)
            }
        }
    }

    private fun show(page: ApiResponse<List<GameRow>>) {
        val meta = page.metaAs<GamesMeta>()
        rows = page.data
        cursor = page.nextCursor ?: meta?.nextCursor
        counts = meta?.counts ?: counts
        pages = 1
        loadedAt = clock.nowMillis()
        more = if (cursor == null) More.None else More.Idle
        isStale = false
        phase = Phase.Ready
    }

    /** A fresh first page above the further ones that are already there. */
    private fun merge(page: ApiResponse<List<GameRow>>) {
        val last = page.data.lastOrNull()
        if (phase != Phase.Ready || pages <= 1 || last == null) return show(page)
        val fresh = page.data.mapTo(mutableSetOf()) { it.ref }
        rows = page.data + rows.filter { it.ref !in fresh && it.playedAt <= last.playedAt }
        counts = page.metaAs<GamesMeta>()?.counts ?: counts
        loadedAt = clock.nowMillis()
        isStale = false
    }

    /** The row at [index] came into view. */
    fun reached(index: Int) {
        if (more == More.Idle && index >= rows.size - ROWS_AHEAD) loadMore()
    }

    fun loadMore() {
        val from = cursor ?: return
        if (more == More.Loading) return
        more = More.Loading
        val asked = filter
        viewModelScope.launch {
            try {
                val page = api.send(GamesApi.mine(asked.asked(), from))
                if (asked != filter || from != cursor) return@launch
                val known = rows.mapTo(mutableSetOf()) { it.ref }
                rows = rows + page.data.filter { it.ref !in known }
                cursor = page.nextCursor ?: page.metaAs<GamesMeta>()?.nextCursor
                pages++
                more = if (cursor == null) More.None else More.Idle
            } catch (_: ApiException) {
                if (asked == filter) more = More.Failed
            }
        }
    }

    // Filters

    fun apply(next: GamesFilter) {
        if (next == filter) return
        filter = next
        if (searchOf(search.text.toString()) != next.query) search.setTextAndPlaceCursorAtEnd(next.query.orEmpty())
        isChanging = phase == Phase.Ready
        if (!isChanging) phase = Phase.Loading
        more = More.None
        cursor = null
        load(first(next))
    }

    fun remove(chip: FilterChip) = apply(filter.without(chip))

    fun clearFilters() = apply(filter.withoutChips().copy(query = null))

    fun clearSearch() {
        search.clearText()
        apply(filter.copy(query = null))
    }

    fun select(source: GameSource?) = apply(filter.copy(source = source))

    /** How many games a filter would show, for the button of the filter sheet. Null when nobody can say. */
    suspend fun total(of: GamesFilter): Int? = try {
        val page = api.send(GamesApi.mine(of.asked(), limit = 0))
        page.total ?: page.metaAs<GamesMeta>()?.filteredTotal
    } catch (_: ApiException) {
        null
    }

    /** All, Replay Chess and the sites with games or a link. Null while there is only one place that games come from. */
    val tabs: List<GameSource?>?
        get() {
            if (counts == null || !canImport) return null
            val sites = listOf(GameSource.ChessCom, GameSource.Lichess)
                .filter { count(it) > 0 || filter.source == it || it.provider in linked }
            return if (sites.isEmpty()) null else listOf(null, GameSource.Replay) + sites
        }

    fun count(source: GameSource?): Int = when (source) {
        null -> counts?.all
        GameSource.Replay -> counts?.replay
        GameSource.ChessCom -> counts?.chesscom
        GameSource.Lichess -> counts?.lichess
    } ?: 0

    val isSourceLinked: Boolean get() = filter.source?.provider in linked

    private val GameSource.provider: AccountProvider?
        get() = when (this) {
            GameSource.Replay -> null
            GameSource.ChessCom -> AccountProvider.ChessCom
            GameSource.Lichess -> AccountProvider.Lichess
        }

    // Imports

    private fun loadImports() {
        viewModelScope.launch {
            try {
                linked = api.send(LinkedAccountsApi.list()).data.items.mapTo(mutableSetOf()) { it.provider }
            } catch (_: ApiException) {
                // The tabs of sites with games are there without it.
            }
            loadImportStatus()
        }
    }

    private suspend fun loadImportStatus() {
        try {
            importing = api.send(LinkedAccountsApi.imports()).data.runs
                .firstOrNull { it.status == ImportStatus.Running || it.status == ImportStatus.Queued }
        } catch (_: ApiException) {
            // The next event asks again.
        }
    }

    // While the screen is open

    private fun take(event: UserEvent) {
        when (event) {
            is UserEvent.GamesChanged, is UserEvent.AnalysisBatch -> refetchSoon()
            is UserEvent.ImportProgress -> {
                val run = importing
                if (run?.ref == event.runRef) {
                    importing = run.copy(imported = event.imported, total = event.total ?: run.total)
                } else if (canImport) {
                    viewModelScope.launch { loadImportStatus() }
                }
            }
            is UserEvent.ImportFinished, is UserEvent.ImportFailed -> {
                viewModelScope.launch { loadImportStatus() }
                refetchSoon()
            }
            is UserEvent.AnalysisQueued -> change(event.gameRef) { it.copy(analysisStatus = AnalysisStatus.Queued) }
            is UserEvent.AnalysisProgress -> change(event.gameRef) { it.copy(analysisStatus = AnalysisStatus.Running) }
            is UserEvent.AnalysisFailed -> change(event.gameRef) { it.copy(analysisStatus = AnalysisStatus.Failed) }
            is UserEvent.AnalysisDone -> change(event.gameRef) {
                it.copy(
                    analysisStatus = AnalysisStatus.Done,
                    accuracy = event.accuracy,
                    momentsCount = event.momentsCount,
                    headline = event.headline,
                )
            }
            else -> Unit
        }
    }

    private fun change(ref: String, to: (GameRow) -> GameRow) {
        if (rows.any { it.ref == ref }) rows = rows.map { if (it.ref == ref) to(it) else it }
    }

    /** At most one request every ten seconds; the last change is never lost. */
    private fun refetchSoon() {
        needsRefetch = true
        if (refetch?.isActive == true) return
        refetch = viewModelScope.launch {
            while (needsRefetch) {
                needsRefetch = false
                refresh()
                delay(REFETCH_MILLIS)
            }
        }
    }

    @AssistedFactory
    interface Factory {
        fun create(start: GamesFilter): ArchiveModel
    }

    private companion object {
        const val TYPING_MILLIS = 250L
        const val REFETCH_MILLIS = 10_000L
        const val FRESH_MILLIS = 60_000L
        const val ROWS_AHEAD = 8
    }
}
