package tech.playchess.replaychess.feature.play.shared

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.SharedPosition
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.ratingPool
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.feature.play.support.BoardRoom
import tech.playchess.replaychess.feature.play.support.ButtonRow
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.GameProblem
import tech.playchess.replaychess.feature.play.support.GameProblemNote
import tech.playchess.replaychess.feature.play.support.LinkField
import tech.playchess.replaychess.feature.play.support.LoadFailed
import tech.playchess.replaychess.feature.play.support.MemberText
import tech.playchess.replaychess.feature.play.support.OwnBarScreen
import tech.playchess.replaychess.feature.play.support.PlayStage
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.StageHeading
import tech.playchess.replaychess.feature.play.support.StageSkeleton
import tech.playchess.replaychess.feature.play.support.Viewer
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.get
import tech.playchess.replaychess.feature.play.support.ownPlayer

@Composable
internal fun SharedPositionScreen(code: String) {
    val model = hiltViewModel<SharedPositionModel, SharedPositionModel.Factory> { it.create(code) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    val navigator = LocalNavigator.current
    OwnBarScreen(
        title = "Shared Position",
        back = null,
        onBack = navigator::pop,
        actions = { if (state.canReport) RcIconButton(RcIcon.Report, "Report This Position", onClick = model::report) },
    ) {
        when (val phase = state.phase) {
            SharedPhase.Loading -> StageSkeleton()
            is SharedPhase.Failed -> LoadFailed(phase.error, "The Position", model::retry)
            SharedPhase.Missing -> Missing(state, model)
            is SharedPhase.Loaded -> Stage(phase.position, state, model)
        }
    }
}

private val OPPONENT = RcPlayer("Opponent", seed = "opponent", style = RcAvatarStyle.Neutral)

@Composable
private fun Stage(position: SharedPosition, state: SharedState, model: SharedPositionModel) {
    val clock = RcClockFace.Idle(position.defaultTc.initialSeconds * 1_000L)
    val pool = ClockPreset.entries.firstOrNull { it.initialSeconds == position.defaultTc.initialSeconds }?.ratingPool
    PlayStage(
        BoardModel(position.fen, orientation = position.sideToMove),
        SharedPositionCopy.board(position),
        room = BoardRoom.Part(0.5f),
        top = { compact ->
            RcPlayerBar(
                OPPONENT,
                BoardEdge.Bottom,
                note = RcPlayerNote("Friend or bot"),
                clock = clock,
                clockLabel = "Time control",
                compact = compact,
            )
        },
        bottom = { compact ->
            RcPlayerBar(
                ownPlayer(state.me?.user, pool?.let { state.ratings?.get(it) }),
                BoardEdge.Top,
                note = RcPlayerNote(position.sideToMove.label),
                clock = clock,
                clockLabel = "Time control",
                compact = compact,
            )
        },
        footer = { Footer(position, state, model) },
    ) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
            Words(position, state)
            if (state.isOwner(position)) OwnerTools(state, model)
            GameProblemNote(state.problem, model::openGame)
        }
    }
}

@Composable
private fun Words(position: SharedPosition, state: SharedState) {
    val colors = RcTheme.colors
    StageHeading(SharedPositionCopy.overline(position, state.isOwner(position)), position.title ?: SharedPositionCopy.UNTITLED)
    FlowRow(
        Modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    ) { SharedPositionCopy.tags(position).forEach { RcTag(it) } }
    position.note?.takeIf(String::isNotEmpty)?.let { RcText("“$it”", RcTextRole.Body, color = colors.text) }
    val explanation = when (val viewer = state.viewer) {
        Viewer.Guest -> SharedPositionCopy.GUEST
        Viewer.Member -> SharedPositionCopy.EXPLAIN
        is Viewer.Paywall -> MemberText.message(viewer.reason, SharedPositionCopy.PURPOSE)
    }
    RcText(explanation, RcTextRole.ButtonSecondary, color = colors.textSoft)
}

@Composable
private fun OwnerTools(state: SharedState, model: SharedPositionModel) {
    val overlays = LocalRcOverlays.current
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        LinkField(state.url)
        ButtonRow(
            Modifier,
            { RcButton("Share…", model::share, it, RcButtonVariant.Secondary, icon = RcIcon.Share) },
            { place ->
                RcButton(
                    "Stop Sharing",
                    {
                        overlays.dialog(
                            RcDialog(
                                title = "Stop Sharing?",
                                text = "The link stops working for everybody who has it.",
                                confirmLabel = "Stop Sharing",
                                onConfirm = model::stopSharing,
                                destructive = true,
                            ),
                        )
                    },
                    place,
                    RcButtonVariant.DangerOutline,
                    loading = state.running == SharedAction.StopSharing,
                )
            },
        )
    }
}

@Composable
private fun ColumnScope.Footer(position: SharedPosition, state: SharedState, model: SharedPositionModel) {
    when (val viewer = state.viewer) {
        Viewer.Member -> {
            val waits = state.problem is GameProblem.Wait
            ButtonRow(
                Modifier,
                {
                    WideButton(
                        "Challenge a Friend",
                        { model.challengeFriend(position) },
                        it,
                        enabled = !waits,
                        loading = state.running == SharedAction.Challenge,
                        loadingLabel = HubCopy.creating(PlayTab.Friend),
                    )
                },
                {
                    WideButton(
                        "Play vs Bot",
                        { model.playBot(position) },
                        it,
                        RcButtonVariant.Secondary,
                        enabled = !waits,
                        loading = state.running == SharedAction.Bot,
                        loadingLabel = HubCopy.creating(PlayTab.Bot),
                    )
                },
            )
        }
        is Viewer.Paywall -> WideButton(MemberText.button(viewer.reason), { model.openPaywall(viewer.reason) })
        Viewer.Guest -> ButtonRow(
            Modifier,
            { WideButton("Sign In", model::signIn, it) },
            { WideButton("Create Account", model::signUp, it, RcButtonVariant.Secondary) },
        )
    }
}

@Composable
private fun Missing(state: SharedState, model: SharedPositionModel) = PlayStage(
    BoardModel(START_FEN, isDimmed = true),
    "Empty board",
    room = BoardRoom.Part(0.45f),
    modifier = Modifier.testTag("shared-position-missing"),
    top = { compact ->
        RcPlayerBar(OPPONENT, BoardEdge.Bottom, note = RcPlayerNote("Friend or bot"), clock = RcClockFace.Untimed, compact = compact)
    },
    bottom = { compact -> RcPlayerBar(ownPlayer(state.me?.user), BoardEdge.Top, clock = RcClockFace.Untimed, compact = compact) },
    footer = { WideButton("Browse Legend Positions", model::openLegendPositions) },
) {
    StageHeading(
        "Not found",
        "This Position Isn’t Available",
        message = "The link may be old, or the person who shared it removed it.",
        color = RcTheme.colors.bad,
    )
}
