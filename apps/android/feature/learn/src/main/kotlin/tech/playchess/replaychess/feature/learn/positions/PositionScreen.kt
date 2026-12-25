package tech.playchess.replaychess.feature.learn.positions

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.PositionDetail
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.FlowTags
import tech.playchess.replaychess.feature.learn.support.LearnActions
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.LearnWindow
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.StageSkeleton
import tech.playchess.replaychess.feature.learn.support.openForMember
import tech.playchess.replaychess.feature.learn.support.stageWidth

/** What can be done on the page of a position. */
internal class PositionActions(
    val refresh: () -> Unit = {},
    val play: () -> Unit = {},
    val openLegend: (String) -> Unit = {},
    val openPositions: () -> Unit = {},
)

@Composable
internal fun PositionScreen(slug: String) {
    val model = hiltViewModel<PositionViewModel, PositionViewModel.Factory> { it.create(slug) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    // Between the back button and the avatar of a narrow phone there is room for one word.
    val width = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    RcTopBarContent(title = if (width < 400.dp) "Position" else "Legend Position")
    PositionPage(
        state,
        PositionActions(
            refresh = model::refresh,
            play = {
                model.analytics.track("legend_cta_clicked", mapOf("position" to slug, "target" to "play"))
                navigator.openForMember(AppRoute.LegendGame(slug, LegendEntry.Detail), state.viewer, model.analytics, "position")
            },
            openLegend = { navigator.push(AppRoute.Legend(it)) },
            openPositions = { navigator.push(AppRoute.Learn(LearnSection.Positions())) },
        ),
    )
}

/** LN4: one position of a legend's game. */
@Composable
internal fun PositionPage(state: PositionState, actions: PositionActions) {
    val page = state.page
    LearnPage(
        isRefreshing = page.isRefreshing,
        onRefresh = actions.refresh,
        bottom = {
            state.playLabel?.let { label ->
                LearnActions(note = "Saved to your games and reviewed by the coach.") {
                    RcButton(
                        label,
                        actions.play,
                        Modifier.fillMaxWidth().testTag("position-play"),
                        size = RcButtonSize.Large,
                        icon = RcIcon.TabPlay,
                        enabled = !page.isOffline,
                    )
                }
            }
        },
    ) { window ->
        LearnColumn {
            if (page.isOffline) OfflineNote(actions.refresh)
            val position = page.value
            when {
                position != null && window.isWide(700.dp) -> Centred(1_120.dp) {
                    Row(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s32)) {
                        Stage(position, Modifier.width(window.stageWidth(beside = 160.dp)))
                        Words(state, position, actions, Modifier.weight(1f).padding(top = RcSize.playerBar))
                    }
                }
                position != null -> {
                    Stage(position)
                    Words(state, position, actions, Modifier.padding(RcSpacing.screenMargin))
                }
                page.isMissing -> RcEmptyState(
                    "Position not found",
                    "This link may be old, or the position was removed. The other legend positions are still there.",
                    art = RcArt.Error404,
                    action = RcAction("Back to Positions", onClick = actions.openPositions),
                )
                page.error != null -> LoadFailure(
                    page.error,
                    "Failed to fetch the position",
                    "The position server didn’t answer. Your connection looks fine.",
                    actions.refresh,
                    page.isRefreshing,
                )
                else -> PositionSkeleton(window)
            }
        }
    }
}

@Composable
private fun Stage(position: PositionDetail, modifier: Modifier = Modifier) {
    val hero = position.heroSide
    val clock = RcClockFace.Idle(position.tc.initialSeconds * 1_000L)
    Column(modifier) {
        RcPlayerBar(
            RcPlayer("Engine", style = RcAvatarStyle.Neutral),
            BoardEdge.Bottom,
            note = RcPlayerNote(PositionState.seat(position, hero.opposite)),
            clock = clock,
        )
        RcBoardPicture(BoardModel(position.fen, hero), position.label, Modifier.fillMaxWidth(), BoardLook.Live)
        RcPlayerBar(
            RcPlayer("You", style = RcAvatarStyle.Ink),
            BoardEdge.Top,
            note = RcPlayerNote(PositionState.seat(position, hero)),
            clock = clock,
            clockLabel = "Your clock",
        )
    }
}

@Composable
private fun Words(state: PositionState, position: PositionDetail, actions: PositionActions, modifier: Modifier = Modifier) {
    Column(modifier.widthIn(max = 560.dp), Arrangement.spacedBy(RcSpacing.s16)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            PositionState.eyebrow(position).takeIf(String::isNotEmpty)?.let { RcOverline(it, heading = false) }
            RcText(PositionState.title(position), RcTextRole.Heading, Modifier.semantics { heading() })
        }
        FlowTags {
            RcTag(LearnText.toMove(position.sideToMove), style = RcTagStyle.Medium)
            RcTag(LearnText.clockTag(position.tc), style = RcTagStyle.Medium)
            RcTag("vs engine", style = RcTagStyle.Medium)
        }
        RcText(PositionState.blurb(position), RcTextRole.Body)
        position.openingName?.trim()?.takeIf(String::isNotEmpty)?.let {
            RcText(LearnText.line(position.ecoCode, it), RcTextRole.Rating, color = RcTheme.colors.textSoft)
        }
        state.hero?.let { hero ->
            RcButton(
                "About This Game",
                { actions.openLegend(hero.slug) },
                Modifier.heightIn(min = RcSize.touchTarget).testTag("position-about"),
                RcButtonVariant.Secondary,
                trailingIcon = RcIcon.Forward,
                description = "About This Game. Opens the page of ${hero.name}",
            )
        }
    }
}

@Composable
private fun PositionSkeleton(window: LearnWindow) {
    val isWide = window.isWide(700.dp)
    StageSkeleton(isWide, if (isWide) window.stageWidth(beside = 160.dp) else window.width, bar = RcSize.playerBar) {
        RcSkeleton(Modifier.width(160.dp).height(11.dp))
        RcSkeleton(Modifier.width(240.dp).height(34.dp))
        RcSkeleton(Modifier.width(200.dp).height(22.dp))
        RcSkeletonText()
    }
}
