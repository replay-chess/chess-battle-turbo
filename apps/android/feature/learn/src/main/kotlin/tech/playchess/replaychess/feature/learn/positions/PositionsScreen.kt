package tech.playchess.replaychess.feature.learn.positions

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.PositionCard
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.LearnActions
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.LearnWindow
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.StageSkeleton
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.learnRow
import tech.playchess.replaychess.feature.learn.support.openForMember

/** What can be done with the positions. */
internal class PositionsActions(
    val refresh: () -> Unit = {},
    val choose: (String) -> Unit = {},
    val toggle: (String) -> Unit = {},
    val clearThemes: () -> Unit = {},
    val play: (String) -> Unit = {},
    val openDetails: (String) -> Unit = {},
    val openLegends: () -> Unit = {},
)

@Composable
internal fun PositionsSection(start: LearnSection.Positions, openLegends: () -> Unit) {
    val model = hiltViewModel<PositionsViewModel, PositionsViewModel.Factory> { it.create(start) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    PositionsPage(
        state,
        PositionsActions(
            refresh = model::refresh,
            choose = model::choose,
            toggle = model::toggle,
            clearThemes = model::clearThemes,
            play = { position ->
                model.analytics.track("legend_cta_clicked", mapOf("position" to position, "target" to "play"))
                navigator.openForMember(AppRoute.LegendGame(position, LegendEntry.Catalogue), state.viewer, model.analytics, "positions")
            },
            openDetails = { navigator.push(AppRoute.LegendPosition(it)) },
            openLegends = openLegends,
        ),
    )
}

/** LN3: the chosen position on the big board, the others below or beside it, and "Play" always in reach. */
@Composable
internal fun PositionsPage(state: PositionsState, actions: PositionsActions) {
    var isFiltering by rememberSaveable { mutableStateOf(false) }
    val page = state.page
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    LearnPage(
        isRefreshing = page.isRefreshing,
        onRefresh = actions.refresh,
        bottom = { state.selected?.let { Buttons(state, it, actions) } },
    ) { window ->
        val isWide = window.isWide(760.dp)
        val choose: (String) -> Unit = {
            actions.choose(it)
            // The board is above the list on a phone.
            if (!isWide) scope.launch { scroll.animateScrollTo(0) }
        }
        LearnColumn(state = scroll) {
            if (page.isOffline) OfflineNote(actions.refresh)
            when {
                page.value == null && page.error == null -> PositionsSkeleton(window, isWide)
                page.value == null -> LoadFailure(
                    page.error!!,
                    "Failed to fetch chess positions",
                    "The position server didn’t answer. Your connection looks fine.",
                    actions.refresh,
                    page.isRefreshing,
                )
                state.available.isEmpty() -> RcEmptyState(
                    "No positions yet",
                    "The legend positions are being prepared. Meet the legends in the meantime.",
                    art = RcArt.Legend,
                    action = RcAction("Browse Legends", onClick = actions.openLegends),
                )
                isWide -> Centred(1_180.dp) {
                    Row(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s24)) {
                        state.selected?.let { Preview(it, isWide = true, Modifier.width(window.boardBesideList())) }
                        PositionList(state, actions, choose, Modifier.weight(1f)) { isFiltering = true }
                    }
                }
                else -> {
                    state.selected?.let { Preview(it, isWide = false) }
                    PositionList(state, actions, choose, Modifier.padding(RcSpacing.screenMargin)) { isFiltering = true }
                }
            }
        }
    }
    if (isFiltering) ThemeSheet(state, actions) { isFiltering = false }
}

@Composable
private fun Preview(position: PositionCard, isWide: Boolean, modifier: Modifier = Modifier) {
    val soft = RcTheme.colors.textSoft
    Column(modifier.testTag("selected-position"), Arrangement.spacedBy(RcSpacing.s12)) {
        RcBoardPicture(BoardModel(position.fen, position.heroSide), position.label, Modifier.fillMaxWidth(), BoardLook.Live)
        Column(
            Modifier.padding(horizontal = if (isWide) 0.dp else RcSpacing.screenMargin),
            Arrangement.spacedBy(RcSpacing.s8),
        ) {
            FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                RcText(LearnText.event(position.event, position.year), RcTextRole.Rating, Modifier.padding(end = RcSpacing.s12), color = soft)
                RcText(LearnText.toMove(position.sideToMove), RcTextRole.Rating, color = soft)
            }
            RcText(position.title, RcTextRole.CardSerif, Modifier.semantics { heading() })
            position.blurb?.trim()?.takeIf(String::isNotEmpty)?.let { RcText(it.curly(), RcTextRole.Ui, color = soft) }
        }
    }
}

@Composable
private fun Buttons(state: PositionsState, position: PositionCard, actions: PositionsActions) = LearnActions {
    val details: @Composable (Modifier) -> Unit = {
        RcButton(
            "See Details",
            { actions.openDetails(position.slug) },
            it.testTag("positions-details"),
            RcButtonVariant.Secondary,
            RcButtonSize.Large,
        )
    }
    val play = state.playLabel
    if (play == null) {
        details(Modifier.fillMaxWidth())
    } else {
        LearnButtons(second = details) {
            RcButton(
                play,
                { actions.play(position.slug) },
                it.testTag("positions-play"),
                size = RcButtonSize.Large,
                icon = RcIcon.TabPlay,
                enabled = !state.page.isOffline,
            )
        }
    }
}

@Composable
private fun PositionList(
    state: PositionsState,
    actions: PositionsActions,
    onChoose: (String) -> Unit,
    modifier: Modifier = Modifier,
    onFilter: () -> Unit,
) {
    val soft = RcTheme.colors.textSoft
    Column(modifier, Arrangement.spacedBy(RcSpacing.s12)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s4)) {
                RcOverline("Featured positions")
                RcText(LearnText.count(state.shown.size, "position"), RcTextRole.Axis, color = soft)
            }
            if (state.chips.isNotEmpty()) {
                RcButton(
                    state.filterLabel,
                    onFilter,
                    Modifier.heightIn(min = RcSize.touchTarget),
                    RcButtonVariant.Secondary,
                    icon = RcIcon.Filter,
                    on = state.themes.isNotEmpty(),
                )
            }
        }
        if (state.shown.isEmpty()) {
            RcEmptyCard(
                "No positions match these themes",
                "Choose fewer themes to see more positions.",
                icon = RcIcon.Filter,
                action = RcAction("Clear Filters", onClick = actions.clearThemes),
            )
        } else {
            RcCard(padding = 0.dp) {
                state.shown.forEachIndexed { index, position ->
                    if (index > 0) RcDivider()
                    PositionRow(position, isSelected = position == state.selected) { onChoose(position.slug) }
                }
            }
        }
        state.hint?.let { RcText(it.curly(), RcTextRole.Ui, color = soft) }
    }
}

@Composable
private fun PositionRow(position: PositionCard, isSelected: Boolean, onClick: () -> Unit) {
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier, Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(position.title, RcTextRole.Button)
            RcText(LearnText.breaking(LearnText.positionRow(position)), RcTextRole.Ui, color = RcTheme.colors.textSoft)
        }
    }
    Row(
        Modifier
            .fillMaxWidth()
            .testTag("position-${position.slug}")
            .learnRow(isSelected, label = "Show the position on the board", onClick = onClick)
            .semantics { selected = isSelected }
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.sheetGap),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        RcMiniBoard(position.fen, "", orientation = position.heroSide)
        val theme = position.themes.firstOrNull()?.let(LearnText::theme)
        if (hasLargeText()) {
            Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s6)) {
                words(Modifier)
                theme?.let { RcTag(it) }
            }
        } else {
            words(Modifier.weight(1f))
            theme?.let { RcTag(it) }
        }
    }
}

@Composable
private fun ThemeSheet(state: PositionsState, actions: PositionsActions, onClose: () -> Unit) = RcSheet(onClose, title = "Filter positions") {
    RcOverline("Theme")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        state.chips.forEach { theme ->
            RcChip(LearnText.theme(theme.key), theme.key in state.themes, { actions.toggle(theme.key) })
        }
    }
    LearnButtons(
        Modifier.padding(top = RcSpacing.s8),
        second = {
            RcButton("Clear", actions.clearThemes, it, RcButtonVariant.Secondary, RcButtonSize.Large, enabled = state.themes.isNotEmpty())
        },
    ) {
        RcButton("Show ${LearnText.count(state.shown.size, "position")}", onClose, it, size = RcButtonSize.Large)
    }
}

@Composable
private fun PositionsSkeleton(window: LearnWindow, isWide: Boolean) =
    StageSkeleton(isWide, if (isWide) window.boardBesideList() else window.width, bar = 0.dp) {
        RcSkeleton(Modifier.width(220.dp).height(26.dp))
        repeat(4) { RcSkeletonRow() }
    }

private fun LearnWindow.boardBesideList(): Dp = minOf(RcSize.maxBoardReview, width * 0.52f)
