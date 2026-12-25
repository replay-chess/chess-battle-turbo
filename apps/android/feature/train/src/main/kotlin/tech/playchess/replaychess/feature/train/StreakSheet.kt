package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.model.Milestone
import tech.playchess.replaychess.core.data.model.Streak
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The day streak and the milestones (07 section 12): what was reached last, and what comes next. */
@Composable
internal fun StreakSheet(streak: Streak, onSeeAll: () -> Unit) {
    val api = LocalAppServices.current.api
    val scope = rememberCoroutineScope()
    val load = remember(api) { ScreenLoad(api, scope) { ProfileApi.milestones() } }
    val state by load.state.collectAsStateWithLifecycle()
    val colors = RcTheme.colors
    FollowLoad(load)
    Column(Modifier.testTag("streak-sheet"), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Row(
            Modifier.semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcArtImage(RcArt.MsStreak7, size = 72.dp)
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcText("${streak.current}", RcTextRole.StatNumber, color = colors.text)
                RcText(
                    "${TrainText.plural(streak.current, "day")} in a row · best ${streak.best}",
                    RcTextRole.Ui,
                    color = colors.textSoft,
                )
            }
        }
        WeekDots(streak.week, streak.aria)
        RcText(
            "Train once a day to keep it. It survives one missed day and starts again after two.",
            RcTextRole.Ui,
            color = colors.textSoft,
        )
        val value = state.value
        if (value != null) {
            value.achieved.firstOrNull()?.let { last -> MilestoneGroup("Latest milestone", listOf(last), areReached = true) }
            if (value.next.isNotEmpty()) MilestoneGroup("Next", value.next.take(3), areReached = false)
        } else if (state.error == null) {
            RcSkeletonRegion { Column { repeat(2) { RcSkeletonRow() } } }
        } else {
            RcText("Your milestones didn’t load.", RcTextRole.Ui, color = colors.textSoft)
        }
        RcButton("See All Milestones", onSeeAll, Modifier.fillMaxWidth(), RcButtonVariant.Secondary)
    }
}

@Composable
private fun MilestoneGroup(title: String, items: List<Milestone>, areReached: Boolean) =
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline(title)
        RcCard(padding = 0.dp) {
            items.forEachIndexed { index, item -> MilestoneRow(item, areReached, last = index == items.lastIndex) }
        }
    }

@Composable
private fun MilestoneRow(item: Milestone, isReached: Boolean, last: Boolean) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowHub)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MilestonePicture(item, isReached)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText(item.title, RcTextRole.Button, color = colors.text)
            if (isReached) {
                item.detail?.let { RcText(it, RcTextRole.Caption, color = colors.textSoft) }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                    // The numbers beside it say the same.
                    Box(Modifier.weight(1f).clearAndSetSemantics {}) {
                        RcProgressBar(if (item.target > 0) item.progress.toFloat() / item.target else 0f, item.title)
                    }
                    RcText("${item.progress} / ${item.target}", RcTextRole.Rating, color = colors.textSoft)
                }
            }
        }
    }
}

@Composable
private fun MilestonePicture(item: Milestone, isReached: Boolean) {
    val size: Dp = RcBoardTokens.miniDefault.dp
    val art = milestoneArt(item.kind, isReached)
    val fen = item.fen
    when {
        art != null -> RcArtImage(art, size = size)
        fen != null -> Box(Modifier.alpha(if (isReached) 1f else RcOpacity.milestoneLocked)) { RcMiniBoard(fen, "") }
        else -> Box(Modifier.size(size).background(RcTheme.colors.fill), contentAlignment = Alignment.Center) {
            RcIconImage(RcIcon.Star, size = RcSize.iconTab, tint = RcTheme.colors.accent)
        }
    }
}

/** The picture of a kind, in colour once it is reached. */
internal fun milestoneArt(kind: String, isReached: Boolean = true): RcArt? = when (kind) {
    "FIRST_REVIEW" -> if (isReached) RcArt.MsFirstReview else RcArt.MsFirstReviewLocked
    "REVIEWS_100" -> if (isReached) RcArt.MsReviews100 else RcArt.MsReviews100Locked
    "RATING_PEAK" -> if (isReached) RcArt.MsRatingPeak else RcArt.MsRatingPeakLocked
    "STREAK_7" -> if (isReached) RcArt.MsStreak7 else RcArt.MsStreak7Locked
    "BANK_FIXED_50" -> if (isReached) RcArt.MsBank50 else RcArt.MsBank50Locked
    "MATE_LIKE_LEGEND" -> if (isReached) RcArt.MsMateLegend else RcArt.MsMateLegendLocked
    "LEGEND_SET" -> if (isReached) RcArt.MsLegendSet else RcArt.MsLegendSetLocked
    "TOURNAMENT_PODIUM" -> if (isReached) RcArt.MsPodium else RcArt.MsPodiumLocked
    // The server may count to other numbers than the set has pictures for ("25 mistakes fixed").
    else -> RcArt.MilestoneLocked.takeIf { !isReached }
}
