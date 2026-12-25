package tech.playchess.replaychess.feature.learn.search

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.PlayerCard
import tech.playchess.replaychess.core.data.model.SearchKind
import tech.playchess.replaychess.core.data.model.SearchResult
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.openForMember

/** What can be done in the search. */
internal class SearchActions(
    val open: (SearchResult) -> Unit = {},
    val openPage: (SearchPage) -> Unit = {},
    val openPlayer: (String) -> Unit = {},
    val openHelp: () -> Unit = {},
    val retry: () -> Unit = {},
    val clear: () -> Unit = {},
)

@Composable
internal fun SearchScreen(start: String?) {
    val model = hiltViewModel<SearchViewModel, SearchViewModel.Factory> { it.create(start) }
    val state by model.state.collectAsStateWithLifecycle()
    val viewer by model.viewer.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val field = remember { FocusRequester() }
    RcTopBarContent(title = "Search")
    // With text in the field the person comes back to the results.
    LaunchedEffect(Unit) { if (model.query.text.isEmpty()) field.requestFocus() }
    SearchPageContent(
        state,
        model.query,
        SearchActions(
            open = { hit ->
                val route = SearchPage.route(hit)
                when {
                    route == null -> Unit
                    hit.type == SearchKind.Game -> navigator.openForMember(route, viewer, model.analytics, "search")
                    else -> navigator.push(route)
                }
            },
            openPage = { navigator.push(it.route) },
            openPlayer = { navigator.push(AppRoute.Player(it)) },
            openHelp = { navigator.push(AppRoute.Help()) },
            retry = model::retry,
            clear = {
                model.clear()
                field.requestFocus()
            },
        ),
        field,
    )
}

/** SY13: one field for everything. */
@Composable
internal fun SearchPageContent(
    state: SearchState,
    query: TextFieldState,
    actions: SearchActions,
    field: FocusRequester = remember { FocusRequester() },
) {
    val focus = LocalFocusManager.current
    LearnPage {
        Column {
            Centred(MAX_WIDTH, Modifier.padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12)) {
                RcSearchField(
                    query,
                    "Search",
                    Modifier.fillMaxWidth().focusRequester(field).testTag("search-field"),
                    "Positions, legends, pages",
                ) { focus.clearFocus() }
            }
            RcDivider()
            // TalkBack says the title of a pane when it changes: how many results there are.
            val found = state.announcement?.takeIf { !state.isSearching }
            LearnColumn(Modifier.semantics { found?.let { paneTitle = it } }) {
                Centred(MAX_WIDTH, Modifier.padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s16)) { Content(state, actions) }
            }
        }
    }
}

@Composable
private fun Content(state: SearchState, actions: SearchActions) {
    when (val content = state.content) {
        SearchState.Content.Popular -> if (state.isSearching) {
            RcSkeletonRegion { Column { repeat(6) { RcSkeletonRow() } } }
        } else {
            RcCard(padding = 0.dp) {
                RcCardHeader("Popular pages")
                SearchPage.entries.forEach { page ->
                    RcHubRow(
                        page.title,
                        { actions.openPage(page) },
                        Modifier.testTag("page-${page.key}"),
                        page.subtitle,
                        page.icon,
                        last = page == SearchPage.entries.last(),
                    )
                }
            }
        }
        is SearchState.Content.Results -> Results(content, actions, Modifier.alpha(if (state.isSearching) RcOpacity.disconnected else 1f))
        is SearchState.Content.Nothing -> RcEmptyCard(
            "Nothing matches “${content.query}”",
            "The help center has guides for every page.",
            icon = RcIcon.Search,
            action = RcAction("Open the Help Center", onClick = actions.openHelp),
            link = RcAction("Clear Search", onClick = actions.clear),
        )
        is SearchState.Content.Failed -> RcEmptyCard(
            if (content.isOffline) "You’re Offline" else "The Search Didn’t Answer",
            if (content.isOffline) {
                "Search needs a connection. Legends and openings you have opened still work."
            } else {
                "Try again in a moment."
            },
            icon = if (content.isOffline) RcIcon.Offline else RcIcon.StatusWarn,
            action = RcAction("Try Again", RcIcon.Retry, loading = state.isSearching, onClick = actions.retry),
        )
    }
}

@Composable
private fun Results(results: SearchState.Content.Results, actions: SearchActions, modifier: Modifier) {
    Column(modifier, Arrangement.spacedBy(RcSpacing.s16)) {
        if (results.hits.isNotEmpty()) {
            RcCard(padding = 0.dp) {
                RcCardHeader("Search results")
                results.hits.forEach { hit ->
                    RcHubRow(
                        hit.title,
                        { actions.open(hit) },
                        Modifier.testTag("hit-${hit.ref}"),
                        hit.subtitle.ifBlank { null }?.let(LearnText::breaking),
                        last = hit == results.hits.last(),
                        leading = { Picture(hit) },
                    )
                }
            }
        }
        if (results.players.isNotEmpty()) {
            RcCard(padding = 0.dp) {
                RcCardHeader("Players")
                results.players.forEach { player ->
                    RcHubRow(
                        player.name,
                        { actions.openPlayer(player.username) },
                        Modifier.testTag("player-${player.username}"),
                        player.line,
                        last = player == results.players.last(),
                        leading = {
                            RcAvatarView(player.name, size = 44.dp, seed = player.username, picture = player.avatarUrl?.let { rememberAsyncImagePainter(it) })
                        },
                    )
                }
            }
        }
    }
}

/** All pictures have one width, so that the titles start on one line. */
@Composable
private fun Picture(hit: SearchResult) {
    val fen = hit.fen
    when {
        hit.type == SearchKind.Legend -> RcAvatarView(hit.title, size = 44.dp, style = RcAvatarStyle.Ink)
        fen != null -> RcMiniBoard(fen, "", size = 44.dp)
        else -> Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
            val icon = when (hit.type) {
                SearchKind.Position, SearchKind.Opening -> RcIcon.OpeningLines
                SearchKind.Game -> RcIcon.TabReview
                SearchKind.Help -> RcIcon.Help
                else -> SearchPage.of(hit.ref)?.icon ?: RcIcon.Info
            }
            RcIconImage(icon, size = 24.dp, tint = RcTheme.colors.textSoft)
        }
    }
}

private val SearchPage.icon: RcIcon
    get() = when (this) {
        SearchPage.Home -> RcIcon.TabHome
        SearchPage.Play -> RcIcon.TabPlay
        SearchPage.How -> RcIcon.Info
        SearchPage.Bank -> RcIcon.MistakeBank
        SearchPage.Legends -> RcIcon.TabLearn
        SearchPage.Games -> RcIcon.TabReview
        SearchPage.Help -> RcIcon.Help
    }

private val PlayerCard.name: String get() = displayName.ifBlank { username }

private val PlayerCard.line: String? get() = headline?.let { "${it.label} ${it.rating}" }

private val MAX_WIDTH = 720.dp
