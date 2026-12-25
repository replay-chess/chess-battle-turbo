package tech.playchess.replaychess.feature.tournaments.arena

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaMissing
import tech.playchess.replaychess.feature.tournaments.support.CenteredState
import tech.playchess.replaychess.feature.tournaments.support.FactLine
import tech.playchess.replaychess.feature.tournaments.support.FollowWays
import tech.playchess.replaychess.feature.tournaments.support.LoadFailed
import tech.playchess.replaychess.feature.tournaments.support.WhileShown
import tech.playchess.replaychess.feature.tournaments.support.phaseAt

/** `/t/{slug}`: the lobby before the start, the arena while it runs. A finished one goes on to its results. */
@Composable
internal fun ArenaScreen(route: AppRoute.Tournament) {
    val model = hiltViewModel<ArenaModel, ArenaModel.Factory> { it.create(route) }
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    FollowWays(model.ways)
    WhileShown(model) { model.run() }
    val isReady = state.phase == ArenaPhase.Ready
    RcTopBarContent(
        title = state.card?.name ?: "Tournament",
        actions = if (!isReady) null else {
            {
                if (state.stage == ArenaStage.Live) EndsIn(state)
                RcIconButton(RcIcon.More, "About This Arena", Modifier.testTag("arena-more")) {
                    overlays.sheet("About This Arena", scrolls = false) { AboutArena(model) }
                }
            }
        },
    )
    when (val phase = state.phase) {
        ArenaPhase.Loading -> ArenaSkeleton()
        is ArenaPhase.Failed -> LoadFailed(phase.error, "the tournament", model::retry)
        ArenaPhase.Missing -> ArenaMissing(isInvite = false)
        is ArenaPhase.Cancelled -> CenteredState(Modifier.testTag("arena-cancelled")) {
            RcEmptyState(
                "Tournament Cancelled",
                ArenaCopy.cancelled(phase.reason),
                icon = RcIcon.Tournaments,
                action = RcAction("Browse Tournaments", onClick = model::openList),
            )
        }
        ArenaPhase.Ready -> if (state.stage == ArenaStage.Live) LiveArena(state, model) else Lobby(state, model)
    }
}

internal fun RcOverlays.askToLeave(model: ArenaModel) = dialog(
    RcDialog(
        "Leave This Tournament?",
        "Your place goes to somebody else. You can join again while there is room.",
        "Leave",
        model::leave,
        dismissLabel = "Stay",
        destructive = true,
    ),
)

private fun RcOverlays.askToEnd(model: ArenaModel) = dialog(
    RcDialog(
        "End the Arena Now?",
        "No new games start. Games in progress still count, then the results are final.",
        "End the Arena",
        model::end,
        dismissLabel = "Keep Playing",
        destructive = true,
    ),
)

/** "ENDS IN 18:42" in the top bar; amber for the last two minutes. */
@Composable
private fun EndsIn(state: ArenaState) {
    val colors = RcTheme.colors
    val isLast = state.isEndingSoon || state.isClosed
    val spoken = "${if (isLast) "Ends soon, last games" else "Ends in"}, ${ArenaCopy.spoken(state.untilEnd)}"
    Column(
        Modifier.testTag("arena-ends").clearAndSetSemantics { contentDescription = spoken },
        horizontalAlignment = Alignment.End,
    ) {
        RcText(if (isLast) "Last games" else "Ends in", RcTextRole.Tag, color = if (isLast) colors.warn else colors.textSoft, maxLines = 1)
        RcText(ArenaCopy.countdown(state.untilEnd), RcTextRole.ClockCompact, color = if (isLast) colors.warn else colors.text, maxLines = 1)
    }
}

/** The rules, and what is not needed often. */
@Composable
internal fun AboutArena(model: ArenaModel) {
    val state by model.state.collectAsStateWithLifecycle()
    val card = state.card ?: return
    val overlays = LocalRcOverlays.current
    val colors = RcTheme.colors
    val leaving = { next: () -> Unit ->
        {
            overlays.closeSheet()
            next()
        }
    }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(vertical = RcSpacing.s16),
        Arrangement.spacedBy(RcSpacing.s16),
    ) {
        Column(Modifier.padding(horizontal = RcSpacing.sheetPadding), Arrangement.spacedBy(RcSpacing.s8)) {
            if (card.description.isNotEmpty()) RcText(card.description, RcTextRole.ButtonSecondary, color = colors.text)
            ArenaFacts(state)
            for (line in ArenaCopy.rules + ArenaCopy.TIE_BREAK) RcText(line, RcTextRole.Ui, color = colors.textSoft)
            state.snapshot?.tournament?.host?.let { RcText("Hosted by ${it.displayName}", RcTextRole.Ui, color = colors.textSoft) }
        }
        Column {
            if (state.inviteUrl != null && card.phaseAt(state.now) != TournamentPhase.Finishing) {
                RcHubRow("Share the Invite Link", leaving(model::share), icon = RcIcon.Share, arrow = false)
            }
            if (state.stage == ArenaStage.Lobby && state.me?.canLeave == true) {
                RcHubRow("Leave the Tournament", leaving { overlays.askToLeave(model) }, icon = RcIcon.SignOut, arrow = false)
            }
            if (state.reportTarget != null) {
                RcHubRow("Report This Tournament", leaving(model::report), icon = RcIcon.Report, arrow = false)
            }
        }
        if (state.stage == ArenaStage.Live && state.me?.isHost == true && !state.isClosed) {
            RcButton(
                "End the Arena",
                leaving { overlays.askToEnd(model) },
                Modifier.fillMaxWidth().padding(horizontal = RcSpacing.sheetPadding).testTag("arena-end"),
                RcButtonVariant.DangerOutline,
                RcButtonSize.Large,
                RcIcon.Stop,
            )
        }
    }
}

/** "FORMAT Arena · 45 min  CLOCK 3+0  SCORING Win 2 · draw 1" */
@Composable
internal fun ArenaFacts(state: ArenaState) {
    val card = state.card ?: return
    val scoring = state.snapshot?.tournament?.scoring ?: return
    FactLine(
        listOf(
            "Format" to ArenaCopy.format(card.durationMinutes),
            "Clock" to card.clock.label,
            "Scoring" to ArenaCopy.scoring(scoring),
        ),
    )
}

@Composable
private fun ArenaSkeleton() = Box(Modifier.fillMaxSize().background(RcTheme.colors.bg), Alignment.TopCenter) {
    RcSkeletonRegion(Modifier.widthIn(max = 640.dp).fillMaxWidth()) {
        Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s12)) {
            RcSkeleton(Modifier.fillMaxWidth().height(120.dp))
            repeat(7) { RcSkeletonRow() }
        }
    }
}
