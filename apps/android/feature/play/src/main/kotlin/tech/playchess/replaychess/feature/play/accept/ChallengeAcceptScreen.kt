package tech.playchess.replaychess.feature.play.accept

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.core.realtime.queue.ratingPool
import tech.playchess.replaychess.feature.play.challenge.ChallengeCopy
import tech.playchess.replaychess.feature.play.support.BoardRoom
import tech.playchess.replaychess.feature.play.support.ButtonNote
import tech.playchess.replaychess.feature.play.support.Fact
import tech.playchess.replaychess.feature.play.support.FactRows
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.LoadFailed
import tech.playchess.replaychess.feature.play.support.MemberText
import tech.playchess.replaychess.feature.play.support.OwnBarScreen
import tech.playchess.replaychess.feature.play.support.PlayStage
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.StageHeading
import tech.playchess.replaychess.feature.play.support.StageSkeleton
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.get
import tech.playchess.replaychess.feature.play.support.ownPlayer
import tech.playchess.replaychess.feature.play.support.ratingText
import tech.playchess.replaychess.feature.play.support.rememberPicture

@Composable
internal fun ChallengeAcceptScreen(code: String) {
    val model = hiltViewModel<ChallengeAcceptModel, ChallengeAcceptModel.Factory> { it.create(code) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    LifecycleStartEffect(model) {
        model.load()
        onStopOrDispose {}
    }
    ChallengeAcceptContent(state, model)
}

@Composable
internal fun ChallengeAcceptContent(state: ChallengeAcceptState, model: ChallengeAcceptModel) {
    val navigator = LocalNavigator.current
    OwnBarScreen(title = "Challenge", back = null, onBack = navigator::pop) {
        when (val phase = state.phase) {
            AcceptPhase.Loading -> StageSkeleton(share = BOARD_SHARE)
            is AcceptPhase.Failed -> LoadFailed(phase.error, "the challenge", model::retry)
            is AcceptPhase.Missing -> Dead(phase.why, state, model)
            is AcceptPhase.Loaded -> when (val join = JoinState.of(phase.challenge, state.me)) {
                is JoinState.Unavailable -> Dead(join.why, state, model)
                else -> Stage(phase.challenge, join, state, model)
            }
        }
    }
}

private const val BOARD_SHARE = 0.42f

// A link that works

@Composable
private fun Stage(challenge: Challenge, join: JoinState, state: ChallengeAcceptState, model: ChallengeAcceptModel) {
    val mine = if (join == JoinState.Own) ChallengeCopy.creatorSide(challenge) else ChallengeCopy.inviteeSide(challenge)
    val clock = RcClockFace.Idle(challenge.tc.initialSeconds * 1_000L)
    PlayStage(
        BoardModel(challenge.position?.fen ?: START_FEN, orientation = mine ?: Side.WHITE),
        ChallengeCopy.board(challenge),
        room = BoardRoom.Part(BOARD_SHARE),
        top = { compact ->
            if (join == JoinState.Own) {
                RcPlayerBar(
                    RcPlayer("Your friend", seed = "friend", style = RcAvatarStyle.Neutral),
                    BoardEdge.Bottom,
                    note = RcPlayerNote("joins from your link"),
                    clock = clock,
                    compact = compact,
                )
            } else {
                val side = ChallengeCopy.side(ChallengeCopy.creatorSide(challenge))
                val waits = join !is JoinState.Started && join !is JoinState.Mine
                RcPlayerBar(
                    creator(challenge),
                    BoardEdge.Bottom,
                    note = RcPlayerNote(if (waits) "$side · waiting for you" else side, pulses = waits),
                    clock = clock,
                    compact = compact,
                )
            }
        },
        bottom = { compact ->
            RcPlayerBar(
                ownPlayer(state.me?.user, challenge.tc.clock?.let { state.ratings?.get(it.ratingPool) }),
                BoardEdge.Top,
                note = RcPlayerNote(ChallengeCopy.side(mine)),
                clock = clock,
                clockLabel = "Your clock",
                compact = compact,
            )
        },
        footer = { Buttons(challenge, join, state, model) },
    ) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
            Words(challenge, join, model)
            state.problem?.let { problem ->
                RcBanner(
                    problem.text,
                    tone = RcBannerTone.Bad,
                    actionLabel = QueueCopy.RETURN_TO_GAME.takeIf { problem.gameRef != null },
                    onAction = { problem.gameRef?.let(model::watch) },
                )
            }
        }
    }
}

private fun Challenge.creatorRating(): String? = creator.rating?.let { ratingText(it, creator.provisional) }

@Composable
private fun creator(challenge: Challenge): RcPlayer {
    val creator = challenge.creator
    return RcPlayer(creator.displayName, challenge.creatorRating(), picture = rememberPicture(creator.avatarUrl), seed = creator.ref)
}

@Composable
private fun Words(challenge: Challenge, join: JoinState, model: ChallengeAcceptModel) {
    val name = challenge.creator.displayName
    when (join) {
        JoinState.Own -> StageHeading(
            "Your own link",
            "Share This Link With a Friend",
            message = "You created this challenge. It opens for whoever you send it to.",
        )
        is JoinState.Started -> StageHeading(
            "Already started",
            "Someone Else Joined First",
            message = "$name’s challenge is being played." + if (join.gameRef != null) " You can watch it." else "",
        )
        else -> {
            StageHeading(ChallengeCopy.acceptOverline(challenge), ChallengeCopy.challengesYou(challenge), message = ChallengeCopy.acceptBody(challenge))
            FactRows(
                listOf(
                    Fact("From", name, challenge.creatorRating()),
                    Fact("Time", ChallengeCopy.clockLong(challenge)),
                    Fact("Colour", ChallengeCopy.colourLine(challenge)),
                ),
            )
            if (join is JoinState.Paywall) {
                RcText(MemberText.message(join.reason, "accept $name’s challenge"), RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
            }
            if (join != JoinState.Guest) {
                RcButton("Report $name", { model.report(challenge) }, variant = RcButtonVariant.Text, icon = RcIcon.Report)
            }
        }
    }
}

@Composable
private fun ColumnScope.Buttons(challenge: Challenge, join: JoinState, state: ChallengeAcceptState, model: ChallengeAcceptModel) {
    when (join) {
        JoinState.Ready -> {
            WideButton(
                "Accept Challenge",
                model::accept,
                Modifier.testTag("challenge-accept"),
                icon = RcIcon.TabPlay,
                enabled = !state.isDeclining,
                loading = state.accepting != Accepting.No,
                loadingLabel = if (state.accepting == Accepting.StillJoining) "Still joining…" else "Joining…",
            )
            RcButton(
                "Decline",
                model::decline,
                variant = RcButtonVariant.Text,
                enabled = state.accepting == Accepting.No,
                loading = state.isDeclining,
            )
        }
        JoinState.Guest -> {
            WideButton(ChallengeCopy.signIn(challenge.creator.displayName), model::signIn)
            WideButton("New Here? Create an Account", model::signUp, variant = RcButtonVariant.Secondary)
            ButtonNote("You’ll come straight back to this challenge.")
        }
        is JoinState.Paywall -> WideButton(MemberText.button(join.reason), { model.openPaywall(join.reason) })
        JoinState.Own -> WideButton("Back to the Link", model::openShare)
        is JoinState.Started -> {
            if (join.gameRef != null) WideButton("Watch the Game", { model.watch(join.gameRef) }, icon = RcIcon.Spectate)
            WideButton("Play Someone Else", model::openHub, variant = RcButtonVariant.Secondary)
        }
        is JoinState.Mine -> WideButton(QueueCopy.GO_TO_BOARD, { model.watch(join.gameRef) }, trailingIcon = RcIcon.Forward)
        is JoinState.Unavailable -> Unit
    }
}

// A link that leads nowhere

/** Neutral: nothing of a dead link is shown, not even who sent it. */
@Composable
private fun Dead(why: DeadLink, state: ChallengeAcceptState, model: ChallengeAcceptModel) {
    val isExpired = why == DeadLink.Expired
    PlayStage(
        BoardModel(START_FEN, isDimmed = true),
        "Empty board",
        modifier = Modifier.testTag("challenge-unavailable"),
        room = BoardRoom.Part(BOARD_SHARE),
        top = { compact ->
            RcPlayerBar(
                RcPlayer(QueueCopy.OPPONENT, seed = "opponent", style = RcAvatarStyle.Neutral),
                BoardEdge.Bottom,
                clock = RcClockFace.Untimed,
                compact = compact,
            )
        },
        bottom = { compact -> RcPlayerBar(ownPlayer(state.me?.user), BoardEdge.Top, clock = RcClockFace.Untimed, compact = compact) },
        footer = { WideButton("Find Another Game", model::openHub) },
    ) {
        StageHeading(
            if (isExpired) "Link expired" else "Unavailable",
            if (isExpired) "This Link Has Expired" else "This Game Doesn’t Exist",
            message = why.message,
            color = if (isExpired) RcTheme.colors.warn else RcTheme.colors.bad,
        )
    }
}
