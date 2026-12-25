package tech.playchess.replaychess.feature.learn.openings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.OpeningCard
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChipGroup
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.LearnGrid
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.wide

/** What can be done with the openings. */
internal class OpeningsActions(
    val refresh: () -> Unit = {},
    val pick: (EcoFamily?) -> Unit = {},
    val clearSearch: () -> Unit = {},
    val loadMore: () -> Unit = {},
    val open: (String) -> Unit = {},
    val openLegends: () -> Unit = {},
)

@Composable
internal fun OpeningsSection(start: LearnSection.Openings, openLegends: () -> Unit) {
    val model = hiltViewModel<OpeningsViewModel, OpeningsViewModel.Factory> { it.create(start) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    OpeningsPage(
        state,
        model.query,
        OpeningsActions(
            refresh = model::refresh,
            pick = model::pick,
            clearSearch = model::clearSearch,
            loadMore = model::loadMore,
            open = { navigator.push(AppRoute.Opening(it)) },
            openLegends = openLegends,
        ),
    )
}

/** LN8: the openings catalogue, all of it or one family. */
@Composable
internal fun OpeningsPage(state: OpeningsState, query: TextFieldState, actions: OpeningsActions) {
    val list = rememberLazyGridState()
    LoadsMore(list, state.hasMore && !state.couldNotLoadMore, actions.loadMore)
    LaunchedEffect(state.family) { if (list.firstVisibleItemIndex > 0) list.scrollToItem(0) }
    LearnPage(isRefreshing = state.isRefreshing, onRefresh = actions.refresh) {
        LearnGrid(list, minCard = 300.dp) {
            if (state.isOffline) wide("offline") { OfflineNote(actions.refresh, Modifier.padding(bottom = RcSpacing.s8)) }
            wide("header") { Header(state.family) }
            // The way back to another family, when it is this one that did not come.
            if (state.error == null || state.family != null) wide("tools") { Tools(state, query, actions) }
            if (state.error != null) {
                wide("error") {
                    LoadFailure(
                        state.error,
                        "The Openings Didn’t Load",
                        "Something went wrong on our side. Try again in a moment.",
                        actions.refresh,
                        state.isRefreshing,
                        link = RcAction("Browse the Legends", onClick = actions.openLegends),
                    )
                }
                return@LearnGrid
            }
            val status = state.status
            when {
                status is OpeningsState.Status.NoMatch -> wide("no-match") {
                    RcEmptyCard(
                        "No opening matches “${status.query}”",
                        "Try an ECO code like C50, a few moves like e4 e5 Nf3, or part of a name.",
                        icon = RcIcon.Search,
                        action = RcAction("Clear Search", onClick = actions.clearSearch),
                    )
                }
                state.rows.isEmpty() && state.isLoading -> wide("loading") { OpeningsSkeleton() }
            }
            items(state.rows, key = OpeningCard::slug, contentType = { "opening" }) { opening ->
                OpeningRow(
                    opening,
                    Modifier.alpha(if (state.isStale) RcOpacity.disconnected else 1f),
                ) { actions.open(opening.slug) }
            }
            if (state.isLoadingMore) {
                wide("more") {
                    Box(Modifier.fillMaxWidth().padding(RcSpacing.s12), contentAlignment = Alignment.Center) { RcSpinner(size = 20.dp) }
                }
            }
            if (state.couldNotLoadMore) wide("more-failed") { MoreFailed(actions.loadMore) }
            wide("sources") {
                RcText(SOURCES, RcTextRole.Caption, Modifier.padding(top = RcSpacing.s8), color = RcTheme.colors.textSoft)
            }
        }
    }
}

/** Asks for the next page a few rows before the end. */
@Composable
private fun LoadsMore(list: LazyGridState, hasMore: Boolean, onMore: () -> Unit) {
    val load by rememberUpdatedState(onMore)
    LaunchedEffect(list, hasMore) {
        if (!hasMore) return@LaunchedEffect
        snapshotFlow { list.layoutInfo.run { (visibleItemsInfo.lastOrNull()?.index ?: 0) to totalItemsCount } }
            .distinctUntilChanged()
            .filter { (last, total) -> total > 0 && last >= total - ROWS_AHEAD }
            .collect { load() }
    }
}

@Composable
private fun Header(family: EcoFamily?) = Column(
    Modifier.padding(bottom = RcSpacing.s8).widthIn(max = 640.dp),
    Arrangement.spacedBy(RcSpacing.s8),
) {
    RcPageHeader(
        if (family == null) "Openings, by family" else "${family.name} · ${family.title}",
        overline = "Learn · Chess openings",
        padding = PaddingValues(),
    )
    if (family != null) RcText(family.intro, RcTextRole.Body, color = RcTheme.colors.textSoft)
}

@Composable
private fun Tools(state: OpeningsState, query: TextFieldState, actions: OpeningsActions) {
    val keyboard = LocalSoftwareKeyboardController.current
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcSearchField(query, "Search openings", Modifier.fillMaxWidth().testTag("openings-search")) { keyboard?.hide() }
        RcChipGroup(
            listOf(RcOption<EcoFamily?>(null, "All")) + EcoFamily.entries.map { RcOption(it, it.chip) },
            selected = state.family,
            onSelect = actions.pick,
            label = "Family",
        )
        state.statusText?.let { text ->
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                RcText(
                    text,
                    RcTextRole.Axis,
                    Modifier.weight(1f, fill = false).testTag("openings-count").semantics { liveRegion = LiveRegionMode.Polite },
                    color = RcTheme.colors.textSoft,
                )
                if (state.status == OpeningsState.Status.SearchFailed(null)) RcButton("Try Again", actions.refresh, variant = RcButtonVariant.Text)
            }
        }
    }
}

/** One opening in the catalogue. */
@Composable
internal fun OpeningRow(opening: OpeningCard, modifier: Modifier = Modifier, onClick: () -> Unit) {
    RcCard(modifier.testTag("opening-${opening.slug}"), padding = RcSpacing.cardPaddingCompact, onClick = onClick) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcMiniBoard(opening.placement, "")
            Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s4)) {
                if (hasLargeText()) {
                    RcText(opening.name, RcTextRole.Button)
                    RcTag(opening.eco)
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                        RcText(opening.name, RcTextRole.Button, Modifier.weight(1f))
                        RcTag(opening.eco)
                    }
                }
                RcText(opening.line, RcTextRole.Rating, color = RcTheme.colors.textSoft)
            }
        }
    }
}

@Composable
private fun MoreFailed(onRetry: () -> Unit) = Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
    RcText("Couldn’t load more.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
    RcButton("Try Again", onRetry, variant = RcButtonVariant.Text)
}

@Composable
private fun OpeningsSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        repeat(8) { RcSkeleton(Modifier.fillMaxWidth().height(84.dp)) }
    }
}

private const val ROWS_AHEAD = 6

/** The licences ask for this line. */
private const val SOURCES =
    "Opening names and lines from the Lichess chess-openings database (CC0). Opening popularity from the Lichess open database (CC0)."
