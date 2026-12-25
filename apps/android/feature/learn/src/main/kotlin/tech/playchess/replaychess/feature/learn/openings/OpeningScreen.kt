package tech.playchess.replaychess.feature.learn.openings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.RcMoveItem
import tech.playchess.replaychess.core.board.game.RcMoveStrip
import tech.playchess.replaychess.core.board.game.RcMoveStripStyle
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.OpeningLegend
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.drill.DrillOrigin
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.FlowTags
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.LearnTransport
import tech.playchess.replaychess.feature.learn.support.LearnWindow
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.StageSkeleton
import tech.playchess.replaychess.feature.learn.support.learnRow
import tech.playchess.replaychess.feature.learn.support.outlined
import tech.playchess.replaychess.feature.learn.support.rememberStudyBoard
import tech.playchess.replaychess.feature.learn.support.stageWidth

/** What can be done on the page of an opening. */
internal class OpeningActions(
    val refresh: () -> Unit = {},
    val goTo: (Int) -> Unit = {},
    val togglePlay: () -> Unit = {},
    val play: (OpeningDetail) -> Unit = {},
    val drill: () -> Unit = {},
    val openLegend: (String) -> Unit = {},
    val openOpenings: () -> Unit = {},
)

@Composable
internal fun OpeningScreen(slug: String) {
    val model = hiltViewModel<OpeningViewModel, OpeningViewModel.Factory> { it.create(slug) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val canFlip = state.page.value != null
    RcTopBarContent(actions = if (canFlip) ({ RcIconButton(RcIcon.FlipBoard, "Flip Board", onClick = model::flip) }) else null)
    LaunchedEffect(Unit) { DrillOrigin.opening = null }
    // Another screen, or the app in the background.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { model.pause() }
    OpeningPage(
        state,
        OpeningActions(
            refresh = model::refresh,
            goTo = model::goTo,
            togglePlay = model::togglePlay,
            play = { opening ->
                model.analytics.track("legend_cta_clicked", mapOf("opening" to slug, "target" to "play"))
                navigator.push(AppRoute.Play(PlaySetup(tab = PlayTab.Bot, opening = opening.ref)))
            },
            drill = {
                DrillOrigin.opening = slug
                navigator.push(AppRoute.OpeningDrill(slug))
            },
            openLegend = { navigator.push(AppRoute.Legend(it)) },
            openOpenings = { navigator.push(AppRoute.Learn(LearnSection.Openings())) },
        ),
    )
}

/** LN9: one opening, with its line on the board. */
@Composable
internal fun OpeningPage(state: OpeningState, actions: OpeningActions) {
    val page = state.page
    LearnPage(
        isRefreshing = page.isRefreshing,
        onRefresh = actions.refresh,
        bottom = { if (state.page.value != null && !it.isWide(WIDE)) Transport(state, actions, onGround = true, isNarrow = it.width < 380.dp) },
    ) { window ->
        LearnColumn {
            if (page.isOffline) OfflineNote(actions.refresh)
            val opening = page.value
            when {
                opening != null && window.isWide(WIDE) -> Centred(1_120.dp) {
                    Row(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s32)) {
                        Column(Modifier.width(window.stageWidth(beside = 180.dp))) {
                            Stage(state, margin = 0.dp)
                            Transport(state, actions, onGround = false, isNarrow = false)
                        }
                        Words(state, opening, actions, margin = 0.dp, Modifier.weight(1f).padding(top = RcSpacing.s32))
                    }
                }
                opening != null -> {
                    Stage(state, RcSpacing.screenMargin)
                    Words(state, opening, actions, RcSpacing.screenMargin, Modifier.padding(vertical = RcSpacing.screenMargin))
                }
                page.isMissing -> RcEmptyState(
                    "We Couldn’t Find That Opening",
                    "It may have moved. Search the catalogue by name, ECO code or moves.",
                    art = RcArt.EntryOpenings,
                    action = RcAction("Browse Openings", onClick = actions.openOpenings),
                )
                page.error != null -> LoadFailure(
                    page.error,
                    "The Opening Didn’t Load",
                    "Something went wrong on our side. Try again in a moment.",
                    actions.refresh,
                    page.isRefreshing,
                )
                else -> OpeningSkeleton(window)
            }
        }
    }
}

@Composable
private fun Stage(state: OpeningState, margin: Dp) = Column {
    Box(Modifier.heightIn(min = RcSpacing.s32).padding(horizontal = margin), contentAlignment = Alignment.CenterStart) {
        RcText(state.label, RcTextRole.Rating, Modifier.testTag("opening-progress"), color = RcTheme.colors.textSoft)
    }
    RcBoard(
        rememberStudyBoard(state.fen, state.orientation, state.lastMove),
        Modifier.fillMaxWidth(),
        BoardLook.Lesson,
        label = state.boardLabel,
    )
}

@Composable
private fun Words(state: OpeningState, opening: OpeningDetail, actions: OpeningActions, margin: Dp, modifier: Modifier = Modifier) {
    val inset = Modifier.padding(horizontal = margin)
    Column(modifier, Arrangement.spacedBy(RcSpacing.s16)) {
        Column(inset, Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(opening.name, RcTextRole.Heading, Modifier.semantics { heading() })
            RcText(LearnText.breaking(LearnText.openingFacts(opening)), RcTextRole.Rating, color = RcTheme.colors.textSoft)
        }
        val moves = remember(opening) { RcMoveItem.list(opening.plies.san.take(OpeningState(state.page).count)) }
        RcMoveStrip(moves, state.ply, actions.goTo, style = RcMoveStripStyle.Review)
        RcText(
            state.idea,
            RcTextRole.Body,
            inset
                .fillMaxWidth()
                // The buttons below stay where they are while the line plays.
                .heightIn(min = 72.dp)
                .testTag("opening-idea")
                .semantics { if (!state.isPlaying) liveRegion = LiveRegionMode.Polite },
        )
        Buttons(state, opening, actions, inset)
        if (opening.legends.isNotEmpty()) Legends(opening.legends.take(MOST_LEGENDS), actions, inset)
        if (opening.prose.isNotEmpty()) {
            Column(inset.widthIn(max = 640.dp).padding(top = RcSpacing.s8), Arrangement.spacedBy(RcSpacing.s12)) {
                RcText("About the ${opening.name}", RcTextRole.CardSerif, Modifier.semantics { heading() })
                opening.prose.forEach { RcText(it, RcTextRole.Body) }
            }
        }
    }
}

@Composable
private fun Buttons(state: OpeningState, opening: OpeningDetail, actions: OpeningActions, modifier: Modifier) {
    val drill: @Composable (Modifier) -> Unit = {
        RcButton("Drill the Line", actions.drill, it.testTag("opening-drill"), RcButtonVariant.Secondary, RcButtonSize.Large)
    }
    LearnButtons(modifier, equal = true, second = drill.takeIf { state.canDrill }) {
        RcButton(
            "Play This Opening",
            { actions.play(opening) },
            it.testTag("opening-play"),
            size = RcButtonSize.Large,
            icon = RcIcon.TabPlay,
        )
    }
}

@Composable
private fun Legends(legends: List<OpeningLegend>, actions: OpeningActions, modifier: Modifier) {
    Column(modifier, Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("Legends who played it")
        FlowTags {
            legends.forEach { legend ->
                Row(
                    Modifier
                        .outlined(RcTheme.colors.borderStrong)
                        .learnRow { actions.openLegend(legend.slug) }
                        .heightIn(min = RcSize.touchTarget)
                        .padding(start = RcSpacing.s8, end = RcSpacing.s12),
                    Arrangement.spacedBy(RcSpacing.s8),
                    Alignment.CenterVertically,
                ) {
                    RcAvatarView(legend.label, size = RcSize.avatarXS, style = RcAvatarStyle.Ink)
                    RcText(legend.label, RcTextRole.Ui)
                }
            }
        }
    }
}

@Composable
private fun Transport(state: OpeningState, actions: OpeningActions, onGround: Boolean, isNarrow: Boolean) {
    LearnTransport(
        onGround = onGround,
        leading = {
            Step(RcIcon.StepFirst, "Start Position", state.canGoBack) { actions.goTo(0) }
            Step(RcIcon.StepBack, "Previous Move", state.canGoBack) { actions.goTo(state.ply - 1) }
        },
        trailing = {
            Step(RcIcon.StepForward, "Next Move", state.canGoOn) { actions.goTo(state.ply + 1) }
            Step(RcIcon.StepLast, "Last Move", state.canGoOn) { actions.goTo(state.count) }
        },
    ) {
        RcButton(
            when {
                state.isPlaying -> "Pause"
                isNarrow -> "Play Line"
                else -> "Play the Line"
            },
            actions.togglePlay,
            it.testTag("opening-play-line"),
            RcButtonVariant.Secondary,
            RcButtonSize.Large,
            enabled = state.count > 0,
        )
    }
}

@Composable
private fun Step(icon: RcIcon, label: String, enabled: Boolean, onClick: () -> Unit) =
    RcIconButton(icon, label, variant = RcIconButtonVariant.Outline, enabled = enabled, onClick = onClick)

@Composable
private fun OpeningSkeleton(window: LearnWindow) {
    val isWide = window.isWide(WIDE)
    StageSkeleton(isWide, if (isWide) window.stageWidth(beside = 180.dp) else window.width, bar = RcSpacing.s32) {
        RcSkeleton(Modifier.width(240.dp).height(30.dp))
        RcSkeleton(Modifier.width(200.dp).height(12.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
        RcSkeleton(Modifier.fillMaxWidth().height(60.dp))
    }
}

private val WIDE = 700.dp
private const val MOST_LEGENDS = 3
