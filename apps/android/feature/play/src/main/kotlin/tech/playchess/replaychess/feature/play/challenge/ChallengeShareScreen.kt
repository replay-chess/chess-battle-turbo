package tech.playchess.replaychess.feature.play.challenge

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.core.realtime.queue.ratingPool
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.support.BoardRoom
import tech.playchess.replaychess.feature.play.support.CenteredState
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.LinkField
import tech.playchess.replaychess.feature.play.support.LoadFailed
import tech.playchess.replaychess.feature.play.support.OwnBarScreen
import tech.playchess.replaychess.feature.play.support.PlayStage
import tech.playchess.replaychess.feature.play.support.QrCode
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.StageHeading
import tech.playchess.replaychess.feature.play.support.StageSkeleton
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.elapsedText
import tech.playchess.replaychess.feature.play.support.get
import tech.playchess.replaychess.feature.play.support.ownPlayer
import tech.playchess.replaychess.feature.play.support.rememberServerNow

@Composable
internal fun ChallengeShareScreen(code: String) {
    val model = hiltViewModel<ChallengeShareModel, ChallengeShareModel.Factory> { it.create(code) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    LifecycleStartEffect(model) {
        model.load()
        onStopOrDispose {}
    }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(model, owner) { owner.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.checkPush() } }
    ChallengeShareContent(state, model)
}

@Composable
internal fun ChallengeShareContent(state: ChallengeShareState, model: ChallengeShareModel) {
    val navigator = LocalNavigator.current
    val challenge = state.challenge
    OwnBarScreen(
        title = challenge?.let { "Friend Game · ${ChallengeCopy.clock(it)}" } ?: "Friend Game",
        back = "Play",
        onBack = navigator::pop,
    ) {
        val phase = state.phase
        when {
            phase == SharePhase.Missing -> CenteredState {
                RcEmptyState(
                    "This Game Doesn’t Exist",
                    "It may have been cancelled, or the link is mistyped.",
                    art = RcArt.Error404,
                    action = RcAction(QueueCopy.BACK_TO_PLAY, onClick = model::openHub),
                )
            }
            phase is SharePhase.Failed -> LoadFailed(phase.error, "the challenge", model::retry)
            challenge == null || phase == SharePhase.Loading -> StageSkeleton(share = BOARD_SHARE)
            else -> Stage(challenge, state, model)
        }
    }
}

private const val BOARD_SHARE = 0.4f

@Composable
private fun Stage(challenge: Challenge, state: ChallengeShareState, model: ChallengeShareModel) {
    val isJoined = state.phase is SharePhase.Joined
    val side = ChallengeCopy.creatorSide(challenge)
    val clock = RcClockFace.Idle(challenge.tc.initialSeconds * 1_000L)
    PlayStage(
        BoardModel(challenge.position?.fen ?: START_FEN, orientation = side ?: Side.WHITE, isDimmed = !isJoined),
        ChallengeCopy.board(challenge),
        room = BoardRoom.Part(BOARD_SHARE),
        top = { compact ->
            RcPlayerBar(
                RcPlayer("Your friend", style = RcAvatarStyle.Neutral, initials = "?"),
                BoardEdge.Bottom,
                note = RcPlayerNote(if (isJoined) "Joined" else "Not joined yet", pulses = state.phase == SharePhase.Waiting),
                clock = clock,
                compact = compact,
            )
        },
        bottom = { compact ->
            RcPlayerBar(
                ownPlayer(state.me, challenge.tc.clock?.let { state.ratings?.get(it.ratingPool) }),
                BoardEdge.Top,
                note = RcPlayerNote("${ChallengeCopy.side(side)} · you"),
                clock = clock,
                clockLabel = "Your clock",
                compact = compact,
            )
        },
        footer = { Buttons(state, model) },
    ) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
            StageHeading(ChallengeCopy.overline(challenge), ChallengeCopy.TITLE, message = state.opponent?.let(ChallengeCopy::sendTo))
            when (state.phase) {
                SharePhase.Waiting -> {
                    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.fieldGap)) {
                        RcOverline("Your Link")
                        LinkField(state.url)
                    }
                    WaitingCard(challenge)
                    if (state.offersPush) {
                        RcButton(
                            ChallengeCopy.TELL_ME,
                            model::askForPush,
                            Modifier.testTag("challenge-tell-me"),
                            RcButtonVariant.Text,
                            icon = RcIcon.SettingsNotifications,
                        )
                    }
                    QrCode(state.url)
                    RcButton(
                        "Cancel Challenge",
                        model::cancel,
                        variant = RcButtonVariant.Text,
                        loading = state.isCancelling,
                        loadingLabel = "Cancelling…",
                    )
                }
                is SharePhase.Joined -> RcBanner("Your friend joined", tone = RcBannerTone.Good)
                SharePhase.Expired -> StateLine("Link expired", RcTheme.colors.warn, ChallengeCopy.EXPIRED)
                SharePhase.Cancelled -> StateLine("Cancelled", RcTheme.colors.textSoft, ChallengeCopy.CANCELLED)
                SharePhase.Loading, SharePhase.Missing, is SharePhase.Failed -> Unit
            }
            state.problem?.let { RcBanner(it, tone = RcBannerTone.Bad) }
        }
    }
}

@Composable
private fun WaitingCard(challenge: Challenge) {
    val colors = RcTheme.colors
    val now = rememberServerNow()
    val waited = maxOf(0, now - (challenge.createdAt.isoMillis() ?: now))
    Row(
        Modifier
            .fillMaxWidth()
            .testTag("challenge-waiting")
            .background(colors.bg)
            .border(RcStroke.hairline, colors.border)
            .padding(RcSpacing.cardPaddingCompact)
            .clearAndSetSemantics { contentDescription = "Waiting for your friend. ${ChallengeCopy.WAITING_NOTE}" },
        Arrangement.spacedBy(RcSpacing.s12),
    ) {
        RcSpinner(Modifier.padding(top = RcSpacing.s4), color = colors.text)
        Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
            RcText("Waiting for your friend · ${elapsedText(waited)}", RcTextRole.Button, color = colors.text)
            RcText(ChallengeCopy.WAITING_NOTE, RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
private fun StateLine(overline: String, color: Color, text: String) = Column(
    Modifier.clearAndSetSemantics {
        contentDescription = "$overline. $text"
        liveRegion = LiveRegionMode.Polite
    },
    Arrangement.spacedBy(RcSpacing.s6),
) {
    RcOverline(overline, color = color, heading = false)
    RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
}

@Composable
private fun ColumnScope.Buttons(state: ChallengeShareState, model: ChallengeShareModel) = when (val phase = state.phase) {
    SharePhase.Waiting -> WideButton("Share Link", model::share, icon = RcIcon.Share)
    is SharePhase.Joined -> WideButton(QueueCopy.GO_TO_BOARD, model::openGame, trailingIcon = RcIcon.Forward)
    SharePhase.Expired, SharePhase.Cancelled -> {
        WideButton(
            if (phase == SharePhase.Expired) "Create a New Link" else "New Link",
            model::createAgain,
            loading = state.isCreating,
            loadingLabel = HubCopy.creating(PlayTab.Friend),
        )
        WideButton(QueueCopy.BACK_TO_PLAY, model::openHub, variant = RcButtonVariant.Secondary)
    }
    SharePhase.Loading, SharePhase.Missing, is SharePhase.Failed -> Unit
}
