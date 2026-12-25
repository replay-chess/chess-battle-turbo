package tech.playchess.replaychess.feature.learn.search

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
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.model.PlayerCard
import tech.playchess.replaychess.core.data.model.SearchKind
import tech.playchess.replaychess.core.data.model.SearchResult
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.viewer

/** The search in pages, legends, positions, openings, help, the person's games and players (docs/native/analysis/09 section 7). */
@Immutable
internal data class SearchState(val content: Content = Content.Popular, val isSearching: Boolean = false) {
    sealed interface Content {
        /** Fewer than two letters. */
        data object Popular : Content

        data class Results(val hits: List<SearchResult>, val players: List<PlayerCard>) : Content {
            val count: Int get() = hits.size + players.size
        }

        data class Nothing(val query: String) : Content

        data class Failed(val isOffline: Boolean) : Content
    }

    /** For TalkBack. */
    val announcement: String?
        get() = when (content) {
            Content.Popular -> null
            is Content.Results -> LearnText.count(content.count, "result")
            is Content.Nothing -> "Nothing matches ${content.query}"
            is Content.Failed -> "The search failed"
        }
}

/** Where a search result leads. Its web address is not used: for the catalogue it is an old one. */
internal enum class SearchPage(val key: String, val title: String, val subtitle: String, val route: AppRoute) {
    Home("home", "Home", "Your next review and recent games", AppRoute.Home),
    Play("play", "Play", "Legend positions, bots, friends, online", AppRoute.Play()),
    How("how", "How coaching works", "Analysis, patterns and puzzles", AppRoute.HowWeGrade),
    Bank("bank", "Mistake Bank", "Positions from your own games", AppRoute.MistakeBank()),
    Legends("legends", "Legends", "Learn from Tal, Morphy, Fischer", AppRoute.Learn(LearnSection.Legends())),
    Games("games", "My games", "Every game, with reviews", AppRoute.Games()),
    Help("help", "Help center", "Guides and answers", AppRoute.Help()),
    ;

    companion object {
        fun of(key: String): SearchPage? = entries.firstOrNull { it.key == key }

        /** Null: only the website has this page, such as the prices and the blog. */
        fun route(hit: SearchResult): AppRoute? = when (hit.type) {
            SearchKind.Legend -> AppRoute.Legend(hit.ref)
            SearchKind.Position -> AppRoute.LegendPosition(hit.ref)
            SearchKind.Opening -> AppRoute.Opening(hit.ref)
            SearchKind.Game -> AppRoute.Review(hit.ref)
            SearchKind.Help -> AppRoute.Help(hit.ref)
            SearchKind.Page -> of(hit.ref)?.route
            SearchKind.Unknown -> null
        }
    }
}

/** SY13: one field for everything. */
@HiltViewModel(assistedFactory = SearchViewModel.Factory::class)
internal class SearchViewModel @AssistedInject constructor(
    @Assisted start: String?,
    private val api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    val analytics: Analytics,
) : ViewModel() {
    /** [person]: the results hold the person's own games. Null: signed out. */
    private data class Key(val query: String, val person: String?, val tries: Int) {
        val isSignedIn: Boolean get() = person != null
    }

    val query = TextFieldState(start.orEmpty())
    val viewer: StateFlow<Viewer> = session.viewer(viewModelScope)

    private val shown = MutableStateFlow(SearchState())
    val state: StateFlow<SearchState> = shown.asStateFlow()

    private val tries = MutableStateFlow(0)

    /** The last answers, the newest at the end. */
    private val remembered = LinkedHashMap<Key, SearchState.Content>()

    init {
        val person = session.state.filter { it != SessionState.Loading }.map(::person)
        viewModelScope.launch {
            combine(snapshotFlow { LearnText.openingQuery(query.text.toString()).lowercase() }, person, tries, ::Key)
                .distinctUntilChanged()
                .collectLatest(::search)
        }
        viewModelScope.launch {
            status.online.drop(1).filter { it }.collect { if (shown.value.content == SearchState.Content.Failed(isOffline = true)) retry() }
        }
    }

    private fun person(session: SessionState): String? = when (session) {
        SessionState.Loading, SessionState.SignedOut -> null
        // The account has not answered yet.
        is SessionState.Connecting -> ""
        is SessionState.SignedIn -> session.me.user.ref
    }

    /** The rows of before stay until the new ones are here. */
    private suspend fun search(key: Key) {
        if (key.query.length < SHORTEST) return show(SearchState.Content.Popular)
        remembered[key]?.let { return show(it) }
        shown.update { it.copy(isSearching = true) }
        delay(PAUSE_MILLIS)
        val content = try {
            ask(key)
        } catch (problem: ApiException) {
            return show(SearchState.Content.Failed(problem.error.isConnectionProblem))
        }
        remembered[key] = content
        if (remembered.size > MOST_REMEMBERED) remembered.remove(remembered.keys.first())
        show(content)
    }

    private suspend fun ask(key: Key): SearchState.Content = coroutineScope {
        // Players are an extra: without them the search still answers.
        val players = async {
            if (!key.isSignedIn) return@async emptyList()
            try {
                api.send(PlayersApi.search(key.query).copy(timeoutMillis = TIMEOUT_MILLIS)).data.items
            } catch (_: ApiException) {
                emptyList()
            }
        }
        val request = if (key.isSignedIn) SupportApi.search(key.query) else SupportApi.publicSearch(key.query)
        val hits = api.send(request.copy(timeoutMillis = TIMEOUT_MILLIS)).data.results
            .filter { SearchPage.route(it) != null }
            .distinctBy { it.type to it.ref }
        val answer = SearchState.Content.Results(hits, players.await())
        if (answer.count == 0) SearchState.Content.Nothing(query.text.toString().trim()) else answer
    }

    private fun show(content: SearchState.Content) = shown.update { SearchState(content) }

    fun retry() = tries.update { it + 1 }

    fun clear() = query.clearText()

    @AssistedFactory
    interface Factory {
        fun create(start: String?): SearchViewModel
    }

    private companion object {
        const val SHORTEST = 2
        const val PAUSE_MILLIS = 150L
        const val TIMEOUT_MILLIS = 8_000L
        const val MOST_REMEMBERED = 20
    }
}
