package tech.playchess.replaychess.feature.tournaments.join

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaMissing
import tech.playchess.replaychess.feature.tournaments.support.FaceRow
import tech.playchess.replaychess.feature.tournaments.support.FollowWays
import tech.playchess.replaychess.feature.tournaments.support.LoadFailed
import tech.playchess.replaychess.feature.tournaments.support.WhileShown
import tech.playchess.replaychess.feature.tournaments.support.WideButton
import tech.playchess.replaychess.feature.tournaments.support.endsMillis
import tech.playchess.replaychess.feature.tournaments.support.finishedMillis
import tech.playchess.replaychess.feature.tournaments.support.isLargeText
import tech.playchess.replaychess.feature.tournaments.support.isRunning
import tech.playchess.replaychess.feature.tournaments.support.phaseAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis

@Composable
internal fun TournamentJoinScreen(entry: JoinEntry) {
    val model = hiltViewModel<TournamentJoinModel, TournamentJoinModel.Factory> { it.create(entry) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    WhileShown(model) { model.run() }
    RcTopBarContent(title = "Join the Tournament")
    when (val phase = state.phase) {
        JoinPhase.Loading -> JoinSkeleton()
        is JoinPhase.Failed -> LoadFailed(phase.error, "the invitation", model::retry)
        JoinPhase.Missing -> ArenaMissing(isInvite = entry.linkCode != null)
        is JoinPhase.Ready -> JoinCard(phase.card, state, model)
    }
}

private val COLUMN_MAX = 560.dp

@Composable
internal fun JoinCard(card: TournamentCard, state: TournamentJoinState, model: TournamentJoinModel) = Column(
    Modifier.fillMaxSize().background(RcTheme.colors.bg),
) {
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val height = maxHeight
        val isWide = maxWidth >= 700.dp && maxWidth > height
        Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), Alignment.TopCenter) {
            if (isWide) {
                Row(Modifier.widthIn(max = 960.dp).padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s24)) {
                    Box(Modifier.weight(1f), Alignment.TopCenter) { Picture(card, min(height * 0.7f, 360.dp)) }
                    Words(card, state, Modifier.weight(1f))
                }
            } else {
                Column(
                    Modifier.widthIn(max = COLUMN_MAX).fillMaxWidth().padding(RcSpacing.screenMargin),
                    Arrangement.spacedBy(RcSpacing.s16),
                    Alignment.CenterHorizontally,
                ) {
                    Picture(card, min(height * 0.34f, 280.dp).coerceAtLeast(160.dp))
                    Words(card, state, Modifier.fillMaxWidth())
                }
            }
        }
    }
    RcBottomActions(insets = false, maxWidth = COLUMN_MAX) {
        state.problem?.let { RcBanner(it, Modifier.testTag("join-problem"), RcBannerTone.Bad) }
        val action = state.action
        val isJoin = action == JoinAction.Join || action == JoinAction.JoinLate
        WideButton(
            state.button,
            model::act,
            Modifier.testTag("join-button"),
            trailingIcon = RcIcon.Forward.takeIf { !isJoin },
            loading = state.isJoining,
            loadingLabel = "Joining…",
        )
        state.gateNote?.let { RcText(it, RcTextRole.Caption, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center) }
        if (action != JoinAction.FindAnother) RcButton("All Tournaments", model::openList, variant = RcButtonVariant.Text)
    }
}

@Composable
private fun Picture(card: TournamentCard, side: Dp) =
    Column(Modifier.width(side), Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterHorizontally) {
        RcBoardPicture(BoardModel(card.source.fen), ArenaCopy.board(card.source), Modifier.size(side))
        RcOverline(ArenaCopy.caption(card.source), Modifier.clearAndSetSemantics {}, heading = false)
    }

@Composable
private fun Words(card: TournamentCard, state: TournamentJoinState, modifier: Modifier) {
    val colors = RcTheme.colors
    val isOver = state.join == JoinState.Finished || state.join == JoinState.Cancelled
    Column(modifier, Arrangement.spacedBy(RcSpacing.s16)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            state.inviter?.let { RcOverline("You’re invited by ${it.displayName}", heading = false) }
            RcText(card.name, RcTextRole.Result, Modifier.semantics { heading() }, color = colors.text)
            if (card.description.isNotEmpty()) RcText(card.description, RcTextRole.ButtonSecondary, color = colors.textSoft)
        }
        Facts(card, state)
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            if (!isLargeText()) FaceRow(card.topAvatars)
            RcText(ArenaCopy.places(card.players, card.cap.takeIf { !isOver }), RcTextRole.Ui, color = colors.textSoft)
        }
        state.notice?.let { notice ->
            RcBanner(
                notice.text,
                Modifier.testTag("join-notice"),
                when (notice.tone) {
                    NoticeTone.Info -> RcBannerTone.Info
                    NoticeTone.Good -> RcBannerTone.Good
                    NoticeTone.Warn -> RcBannerTone.Warn
                },
            )
        }
        if (!isOver) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                for (rule in ArenaCopy.rules) {
                    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                        RcText("·", RcTextRole.Ui, Modifier.clearAndSetSemantics {}, color = colors.textSoft)
                        RcText(rule, RcTextRole.Ui, color = colors.textSoft)
                    }
                }
            }
        }
    }
}

@Composable
private fun Facts(card: TournamentCard, state: TournamentJoinState) {
    val isRunning = card.phaseAt(state.now).isRunning
    val end = card.endsMillis
    val start = when {
        state.join == JoinState.Finished -> "Finished" to ArenaCopy.day(card.finishedMillis)
        state.join == JoinState.Cancelled -> "Starts in" to "–"
        isRunning && end != null -> "Ends" to ArenaCopy.time(end)
        isRunning -> "Started" to ArenaCopy.time(card.startsMillis)
        else -> "Starts in" to ArenaCopy.startsIn(state.untilStart)
    }
    val facts = listOf(start, "Length" to "${card.durationMinutes} min", "Clock" to card.clock.label)
    if (isLargeText()) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            facts.forEachIndexed { index, fact -> FactBox(fact, index == 0, Modifier.fillMaxWidth()) }
        }
    } else {
        Row(Modifier.height(IntrinsicSize.Max), Arrangement.spacedBy(RcSpacing.s8)) {
            facts.forEachIndexed { index, fact -> FactBox(fact, index == 0, Modifier.weight(1f).fillMaxHeight()) }
        }
    }
}

@Composable
private fun FactBox(fact: Pair<String, String>, isMono: Boolean, modifier: Modifier) = Column(
    modifier
        .background(RcTheme.colors.surface)
        .border(RcStroke.hairline, RcTheme.colors.border)
        .semantics(mergeDescendants = true) {}
        .padding(RcSpacing.s12),
    Arrangement.spacedBy(RcSpacing.s4),
) {
    RcOverline(fact.first, heading = false)
    RcText(fact.second, if (isMono) RcTextRole.Move else RcTextRole.Button, color = RcTheme.colors.text)
}

@Composable
private fun JoinSkeleton() = Box(Modifier.fillMaxSize().background(RcTheme.colors.bg), Alignment.TopCenter) {
    RcSkeletonRegion(Modifier.widthIn(max = COLUMN_MAX).fillMaxWidth()) {
        Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s16)) {
            RcSkeleton(Modifier.align(Alignment.CenterHorizontally).size(240.dp))
            RcSkeleton(Modifier.size(140.dp, RcSpacing.s12))
            RcSkeleton(Modifier.size(240.dp, RcSpacing.s32))
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                repeat(3) { RcSkeleton(Modifier.weight(1f).height(64.dp)) }
            }
            RcSkeleton(Modifier.fillMaxWidth().height(RcSpacing.s12))
            RcSkeleton(Modifier.size(220.dp, RcSpacing.s12))
        }
    }
}
