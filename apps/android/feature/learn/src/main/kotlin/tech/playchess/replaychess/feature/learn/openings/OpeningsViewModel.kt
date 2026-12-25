package tech.playchess.replaychess.feature.learn.openings

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.OpeningCard
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.viewer

/** The openings list: one family or all, page by page, or a search (docs/native/analysis/09 section 5.9). */
@Immutable
internal data class OpeningsState(
    val family: EcoFamily? = null,
    val rows: List<OpeningCard> = emptyList(),
    val status: Status = Status.Browsing(null),
    /** The first page did not come. */
    val error: ApiError? = null,
    /** The list is on the screen from the phone's memory, and the server cannot be reached. */
    val isOffline: Boolean = false,
    /** The rows are those of before: another family, or the list without the search. */
    val isStale: Boolean = false,
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
    val hasMore: Boolean = false,
    val isLoadingMore: Boolean = false,
    val couldNotLoadMore: Boolean = false,
) {
    sealed interface Status {
        data class Browsing(val total: Int?) : Status

        data object Searching : Status

        /** [isCut]: there are more, and only a longer search shows them. */
        data class Matches(val count: Int, val isCut: Boolean) : Status

        data class NoMatch(val query: String) : Status

        /** [retryAfterSeconds] counts down. Null: the person can try again. */
        data class SearchFailed(val retryAfterSeconds: Int?) : Status
    }

    /** Something that a connection would mend. */
    val isWaitingForNetwork: Boolean
        get() = isOffline || error?.isConnectionProblem == true || status == Status.SearchFailed(null)

    val statusText: String?
        get() = when (status) {
            is Status.Browsing -> status.total?.let { LearnText.count(it, "opening") }
            Status.Searching -> "Searching…"
            is Status.Matches -> when {
                status.isCut -> "Showing the ${status.count} best matches. Refine your search."
                status.count == 1 -> "1 match"
                else -> "${status.count} matches"
            }
            is Status.NoMatch -> null
            is Status.SearchFailed ->
                "Couldn’t search the openings." + status.retryAfterSeconds?.let { " Try again in $it\u00A0s." }.orEmpty()
        }
}

/** LN8: the openings catalogue. */
@HiltViewModel(assistedFactory = OpeningsViewModel.Factory::class)
internal class OpeningsViewModel @AssistedInject constructor(
    @Assisted start: LearnSection.Openings,
    private val api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    private val analytics: Analytics,
) : ViewModel() {
    /** What the list shows. A change of it loads again. [search] null: browsing. */
    private data class Key(val family: EcoFamily?, val search: String?, val version: String?)

    val query = TextFieldState(start.query.orEmpty())

    private val shown = MutableStateFlow(OpeningsState(family = EcoFamily.of(start.eco?.toString())))
    val state: StateFlow<OpeningsState> = shown.asStateFlow()

    private var wanted: Key? = null
    private var loaded: Key? = null
    private var cursor: String? = null

    /** The phone has no network. */
    private var isCutOff = false
    private var more: Job? = null
    private var again: Job? = null
    private var countdown: Job? = null

    /** What the line above the list says without a search. */
    private var browsing = OpeningsState.Status.Browsing(null)

    init {
        val family = MutableStateFlow(shown.value.family)
        viewModelScope.launch { shown.collect { family.value = it.family } }
        val search = snapshotFlow { LearnText.openingQuery(query.text.toString()).takeIf { it.length >= SHORTEST } }
        viewModelScope.launch {
            combine(family, search, session.viewer(viewModelScope).filter { it.isKnown }) { eco, words, who ->
                Key(eco, words, who.catalogVersion)
            }.distinctUntilChanged().collectLatest { key ->
                wanted = key
                load(key, waits = true)
            }
        }
        viewModelScope.launch {
            status.online.collect { isOnline ->
                isCutOff = !isOnline
                if (isCutOff) {
                    shown.update { it.copy(isOffline = it.rows.isNotEmpty()) }
                } else if (shown.value.isWaitingForNetwork) {
                    refresh()
                }
            }
        }
    }

    fun pick(family: EcoFamily?) {
        if (family == shown.value.family) return
        analytics.track("openings_family_selected", mapOf("family" to (family?.name ?: "all")))
        shown.update { it.copy(family = family) }
    }

    fun clearSearch() = query.clearText()

    /** Pull to refresh, and "Try Again". */
    fun refresh() {
        val key = wanted ?: return
        if (again?.isActive == true) return
        again = viewModelScope.launch {
            shown.update { it.copy(isRefreshing = true) }
            load(key, waits = false)
            shown.update { it.copy(isRefreshing = false) }
        }
    }

    /**
     * Loads the first page. A search waits for the person to stop typing, and the rows of before stay until the new ones are
     * here.
     */
    private suspend fun load(key: Key, waits: Boolean) {
        more?.cancel()
        countdown?.cancel()
        shown.update {
            it.copy(
                isLoading = true,
                isLoadingMore = false,
                isStale = loaded != key,
                // What went wrong belongs to the list of before.
                error = it.error.takeIf { !waits },
                status = when {
                    key.search != null -> OpeningsState.Status.Searching
                    // The search was taken back before its answer came: the list is still here.
                    loaded == key -> browsing
                    else -> OpeningsState.Status.Browsing(null)
                },
            )
        }
        if (key.search != null && waits) delay(PAUSE_MILLIS)
        val request = CatalogApi.openings(key.search, key.family?.key, version = key.version)
        if (key.search == null && loaded != key) api.cached(request)?.let { show(it, key) }
        try {
            val answer = api.send(request)
            if (key != wanted) return
            show(answer, key)
            if (key.search != null) analytics.track("openings_searched", mapOf("results" to answer.data.size))
        } catch (problem: ApiException) {
            if (key == wanted) failed(problem.error, key)
        }
    }

    private fun failed(error: ApiError, key: Key) {
        val isHere = loaded == key
        // Without its rows a list has to load again.
        if (!isHere) loaded = null
        shown.update {
            val rows = it.copy(isLoading = false, isStale = false, rows = if (isHere) it.rows else emptyList(), hasMore = isHere && it.hasMore)
            when {
                key.search != null -> rows.copy(status = OpeningsState.Status.SearchFailed(error.retryAfterSeconds?.coerceAtLeast(1)))
                isHere -> rows.copy(isOffline = isCutOff || error.isConnectionProblem)
                else -> rows.copy(error = error)
            }
        }
        if (key.search != null && error.retryAfterSeconds != null) countDown()
    }

    /** Nobody can search again before the server lets them. */
    private fun countDown() {
        countdown = viewModelScope.launch {
            while (true) {
                val left = (shown.value.status as? OpeningsState.Status.SearchFailed)?.retryAfterSeconds ?: return@launch
                delay(1_000)
                shown.update { it.copy(status = OpeningsState.Status.SearchFailed((left - 1).takeIf { rest -> rest > 0 })) }
            }
        }
    }

    private fun show(answer: ApiResponse<List<OpeningCard>>, key: Key) {
        loaded = key
        cursor = answer.nextCursor.takeIf { key.search == null }
        val rows = answer.data
        if (key.search == null) browsing = OpeningsState.Status.Browsing(answer.total ?: rows.size.takeIf { cursor == null })
        shown.update {
            it.copy(
                rows = rows,
                status = when {
                    key.search == null -> browsing
                    rows.isEmpty() -> OpeningsState.Status.NoMatch(query.text.toString().trim())
                    else -> OpeningsState.Status.Matches(rows.size, isCut = rows.size >= BEST_MATCHES)
                },
                error = null,
                isOffline = isCutOff && rows.isNotEmpty(),
                isStale = false,
                isLoading = false,
                hasMore = cursor != null,
                couldNotLoadMore = false,
            )
        }
    }

    /** The next page, when the end of the list comes near. */
    fun loadMore() {
        val key = loaded ?: return
        val from = cursor ?: return
        if (more?.isActive == true || key != wanted) return
        more = viewModelScope.launch {
            shown.update { it.copy(isLoadingMore = true, couldNotLoadMore = false) }
            try {
                val answer = api.send(CatalogApi.openings(family = key.family?.key, cursor = from, version = key.version))
                cursor = answer.nextCursor
                shown.update {
                    it.copy(rows = (it.rows + answer.data).distinctBy(OpeningCard::slug), hasMore = cursor != null, isLoadingMore = false)
                }
            } catch (problem: ApiException) {
                shown.update { it.copy(isLoadingMore = false, couldNotLoadMore = true) }
                // The catalogue has changed since the first page: the list starts again.
                if (problem.error.code == ApiErrorCode.VALIDATION_FAILED) refresh()
            }
        }
    }

    @AssistedFactory
    interface Factory {
        fun create(start: LearnSection.Openings): OpeningsViewModel
    }

    private companion object {
        const val SHORTEST = 2
        const val PAUSE_MILLIS = 200L

        /** The server never sends more for a search. */
        const val BEST_MATCHES = 48
    }
}
