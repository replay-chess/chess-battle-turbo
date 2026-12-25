package tech.playchess.replaychess.feature.profile.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.Milestone
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.chart.rcSigned
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ProfileText
import tech.playchess.replaychess.feature.profile.art
import tech.playchess.replaychess.feature.profile.icon
import tech.playchess.replaychess.feature.profile.ui.isLargeText

private val MiniBoard: Dp = 48.dp
private val MilestonePicture: Dp = 56.dp

/** The person's own game opens in the review, somebody else's as it was played. Both need an account. */
internal fun Navigator.openGame(ref: String, isOwn: Boolean, signedIn: Boolean) = when {
    !signedIn -> present(AppRoute.SignIn())
    isOwn -> push(AppRoute.Review(ref))
    else -> push(AppRoute.Game(ref))
}

/** The last position, who it was against, and how it ended. */
@Composable
internal fun ProfileGameRow(row: GameRow, isOwn: Boolean, signedIn: Boolean, modifier: Modifier = Modifier, first: Boolean = false) {
    val colors = RcTheme.colors
    val navigator = LocalNavigator.current
    val spoken = ProfileText.spoken(row)
    val large = isLargeText
    val end: @Composable () -> Unit = {
        RcTag(ProfileText.word(row.result), tone = ProfileText.tone(row.result))
        RcText(row.ratingDelta?.let(::rcSigned) ?: row.playedAtLabel, RcTextRole.Axis, color = colors.textSoft, maxLines = 1)
    }
    Row(
        modifier
            .fillMaxWidth()
            .testTag("profile-game")
            .then(if (first) Modifier else Modifier.rcEdges(colors.borderSubtle, top = true))
            .clickable(role = Role.Button) { navigator.openGame(row.ref, isOwn, signedIn) }
            .clearAndSetSemantics { contentDescription = spoken }
            .padding(vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcMiniBoard(row.finalFen, "", orientation = row.color, size = MiniBoard)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                RcText(
                    row.opponent.name, RcTextRole.Button, Modifier.weight(1f, fill = false).alignByBaseline(),
                    color = colors.text, maxLines = if (large) 2 else 1,
                )
                ProfileText.opponentRating(row)?.let {
                    RcText(it, RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft, maxLines = 1)
                }
            }
            RcText(ProfileText.about(row), RcTextRole.Ui, color = colors.textSoft, maxLines = if (large) 3 else 1)
            if (large) {
                FlowRow(
                    Modifier.padding(top = RcSpacing.s4),
                    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
                    verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) { end() }
            }
        }
        if (!large) Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) { end() }
    }
}

/** A reached milestone with its date, or a goal with how far it is. */
@Composable
internal fun MilestoneRow(item: Milestone, signedIn: Boolean, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    val navigator = LocalNavigator.current
    val reachedAt = item.achievedAt
    // A link to the page that is open leads nowhere.
    val href = item.href?.takeIf { signedIn && it != "/profile" }
    Row(
        modifier
            .fillMaxWidth()
            .background(colors.surface)
            .border(RcStroke.hairline, if (reachedAt != null) colors.border else colors.borderSubtle)
            .then(if (href == null) Modifier else Modifier.clickable(role = Role.Button) { navigator.open(href) })
            .semantics(mergeDescendants = true) {}
            .padding(RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MilestonePictureOf(item)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(
                reachedAt?.let(ProfileText::day) ?: "${ProfileText.number(item.progress)} / ${ProfileText.number(item.target)}",
                RcTextRole.Overline,
                color = colors.textSoft,
            )
            RcText(item.title, RcTextRole.Button, color = colors.text)
            item.detail?.let { RcText(it, RcTextRole.Ui, color = colors.textSoft) }
            if (reachedAt == null) {
                RcProgressBar(
                    item.progress / item.target.coerceAtLeast(1).toFloat(),
                    "${item.progress} of ${item.target}",
                    Modifier.padding(top = RcSpacing.s4),
                )
            }
        }
        if (href != null) RcIconImage(RcIcon.RowChevron, size = RcSize.iconControl, tint = colors.textSoft)
    }
}

@Composable
private fun MilestonePictureOf(item: Milestone) {
    val reached = item.achievedAt != null
    val fen = item.fen
    val art = item.art
    // The pictures of what is still ahead are pale already.
    val isPale = !reached && (fen != null || art == null)
    Box(
        Modifier.size(MilestonePicture).alpha(if (isPale) RcOpacity.milestoneLocked else 1f).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        when {
            fen != null -> RcMiniBoard(fen, "", size = MilestonePicture)
            art != null && art.isAvailable -> RcArtImage(art, size = MilestonePicture)
            else -> Box(Modifier.size(MilestonePicture).background(RcTheme.colors.fill), contentAlignment = Alignment.Center) {
                RcIconImage(item.icon, size = RcSize.iconTab, tint = RcTheme.colors.text)
            }
        }
    }
}

/** Rows that load, in the places of the real ones. */
@Composable
internal fun SkeletonRows(rows: Int = 5) = Column {
    repeat(rows) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = RcSpacing.s8),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcSkeleton(Modifier.size(MiniBoard))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                RcSkeleton(Modifier.fillMaxWidth(0.5f).height(12.dp))
                RcSkeleton(Modifier.fillMaxWidth(0.7f).height(10.dp))
            }
            RcSkeleton(Modifier.size(40.dp, 20.dp))
        }
    }
}

/** Numbers in the colours of a win and a loss, side by side. */
@Composable
internal fun ResultTiles(items: List<Triple<String, Int, Color>>, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    val tile: @Composable (Triple<String, Int, Color>, Modifier) -> Unit = { (name, count, color), place ->
        Column(
            place
                .background(colors.surface)
                .border(RcStroke.hairline, colors.border)
                .semantics(mergeDescendants = true) {}
                .padding(RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        ) {
            RcText(name, RcTextRole.Overline, color = colors.textSoft, maxLines = 1)
            RcText(ProfileText.number(count), RcTextRole.StatNumber, color = color, maxLines = 1)
        }
    }
    if (isLargeText) {
        Column(modifier.fillMaxWidth()) { items.forEach { tile(it, Modifier.fillMaxWidth()) } }
    } else {
        Row(modifier.fillMaxWidth().height(IntrinsicSize.Min)) { items.forEach { tile(it, Modifier.weight(1f).fillMaxHeight()) } }
    }
}

/** A name, a number, and an arrow when it opens something. */
@Composable
internal fun FactRow(name: String, value: String, detail: String?, modifier: Modifier = Modifier, last: Boolean = false, onClick: (() -> Unit)? = null) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSettings)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .then(if (onClick == null) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick))
            .semantics(mergeDescendants = true) {}
            .padding(vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            RcText(name, RcTextRole.ButtonSecondary, color = colors.text)
            if (!detail.isNullOrEmpty()) RcText(detail, RcTextRole.Ui, color = colors.textSoft)
        }
        RcText(value, RcTextRole.Rating, color = colors.text, maxLines = 1)
        if (onClick != null) RcIconImage(RcIcon.RowChevron, size = RcSize.iconControl, tint = colors.textSoft)
    }
}
