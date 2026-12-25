package tech.playchess.replaychess.feature.learn.legends

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.model.LegendCard
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChipGroup
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnGrid
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.LegendPortrait
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.wide

@Composable
internal fun LegendsSection(start: LearnSection.Legends, openPositions: () -> Unit) {
    val model = hiltViewModel<LegendsViewModel, LegendsViewModel.Factory> { it.create(start) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    LegendsPage(
        state,
        model.query,
        onRefresh = model::refresh,
        onPick = model::pick,
        onClear = model::clear,
        onSearch = model::searched,
        openPositions = openPositions,
        openLegend = { navigator.push(AppRoute.Legend(it)) },
    )
}

/** LN1: all legends. */
@Composable
internal fun LegendsPage(
    state: LegendsState,
    query: TextFieldState,
    onRefresh: () -> Unit = {},
    onPick: (EraKey?) -> Unit = {},
    onClear: () -> Unit = {},
    onSearch: () -> Unit = {},
    openPositions: () -> Unit = {},
    openLegend: (String) -> Unit = {},
) {
    var isFiltering by rememberSaveable { mutableStateOf(false) }
    val page = state.page
    LearnPage(isRefreshing = page.isRefreshing, onRefresh = onRefresh) {
        LearnGrid(rememberLazyGridState(), minCard = 232.dp) {
            if (page.isOffline) wide("offline") { OfflineNote(onRefresh, Modifier.padding(bottom = RcSpacing.s8)) }
            wide("header") {
                RcPageHeader(
                    "Play through the games that shaped chess",
                    Modifier.padding(bottom = RcSpacing.s8),
                    overline = "Learn · Chess legends",
                    padding = PaddingValues(),
                )
            }
            when {
                page.value == null && page.error == null -> wide("loading") { LegendsSkeleton() }
                page.value == null -> wide("error") {
                    LoadFailure(
                        page.error!!,
                        "Failed to fetch the legends",
                        "The catalogue server didn’t answer. Your connection looks fine.",
                        onRefresh,
                        page.isRefreshing,
                        link = RcAction("Legend Positions", onClick = openPositions),
                    )
                }
                state.legends.isEmpty() -> wide("empty") {
                    RcEmptyState(
                        "No Legends Yet",
                        "The legends are being prepared. The legend positions are ready to play.",
                        art = RcArt.Legend,
                        action = RcAction("Legend Positions", onClick = openPositions),
                    )
                }
                else -> {
                    wide("tools") { Tools(state, query, onSearch) { isFiltering = true } }
                    if (state.shown.isEmpty()) {
                        wide("no-match") {
                            RcEmptyCard(
                                state.noMatchTitle,
                                "Try another name or clear the filter.",
                                icon = RcIcon.Search,
                                action = RcAction("Clear Search", onClick = onClear),
                            )
                        }
                    }
                    items(state.shown, key = LegendCard::slug, contentType = { "legend" }) { legend ->
                        LegendRow(legend, state.viewer.showsPractice, Modifier.animateItem()) { openLegend(legend.slug) }
                    }
                }
            }
        }
    }
    if (isFiltering) EraSheet(state, onPick) { isFiltering = false }
}

@Composable
private fun Tools(state: LegendsState, query: TextFieldState, onSearch: () -> Unit, onFilter: () -> Unit) {
    val keyboard = LocalSoftwareKeyboardController.current
    val era = LearnText.era(state.era)
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        LearnButtons(
            isElastic = true,
            second = {
                RcButton(
                    era ?: "Filter",
                    onFilter,
                    it.heightIn(min = RcSize.input),
                    variant = RcButtonVariant.Secondary,
                    icon = RcIcon.Filter,
                    on = era != null,
                    description = era?.let { name -> "Filter: $name" },
                )
            },
        ) {
            RcSearchField(query, "Search legends", it.testTag("legends-search")) {
                keyboard?.hide()
                onSearch()
            }
        }
        RcText(
            LearnText.count(state.shown.size, "legend"),
            RcTextRole.Axis,
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = RcTheme.colors.textSoft,
        )
    }
}

@Composable
private fun EraSheet(state: LegendsState, onPick: (EraKey?) -> Unit, onClose: () -> Unit) {
    RcSheet(onClose, title = "Filter legends") {
        RcOverline("Era")
        RcChipGroup(
            listOf(RcOption<EraKey?>(null, "All")) + state.eras.map { RcOption(it, LearnText.era(it).orEmpty()) },
            selected = state.era,
            onSelect = onPick,
            label = "Era",
        )
        RcButton(
            "Show ${LearnText.count(state.shown.size, "legend")}",
            onClose,
            Modifier.fillMaxWidth().padding(top = RcSpacing.s8),
            size = RcButtonSize.Large,
        )
    }
}

/** One legend in the catalogue. */
@Composable
internal fun LegendRow(legend: LegendCard, showsLessons: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val soft = RcTheme.colors.textSoft
    RcCard(modifier.testTag("legend-${legend.slug}"), padding = RcSpacing.cardPaddingCompact, onClick = onClick) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            LegendPortrait(legend.name, legend.portrait?.url96, size = 44.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                // The wordmark role stops growing with the text size of the phone.
                RcText(legend.name, if (hasLargeText()) RcTextRole.CardSerif else RcTextRole.Wordmark)
                RcText(LearnText.breaking(LearnText.legendMeta(legend)), RcTextRole.Rating, color = soft)
                RcText(LearnText.breaking(LearnText.legendCounts(legend, showsLessons)), RcTextRole.Rating, color = soft)
            }
        }
    }
}

@Composable
private fun LegendsSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.input))
        RcSkeleton(Modifier.padding(vertical = RcSpacing.s4).width(80.dp).height(12.dp))
        repeat(7) { RcSkeleton(Modifier.fillMaxWidth().height(92.dp)) }
    }
}
