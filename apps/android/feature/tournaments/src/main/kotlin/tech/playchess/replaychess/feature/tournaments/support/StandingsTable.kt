package tech.playchess.replaychess.feature.tournaments.support

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Stays the same while the row moves up and down. */
internal val StandingRow.key: String get() = player.ref ?: "${player.displayName}-$rank"

/** A line on both sides: the rows of one box. */
@Composable
internal fun Modifier.boxed(isFirst: Boolean = false, isLast: Boolean = false): Modifier = this
    .background(RcTheme.colors.surface)
    .rcEdges(RcTheme.colors.border, top = isFirst, bottom = isLast, left = true, right = true)

/** The width of a column of numbers. It grows with the text, so "12" never breaks. */
@Composable
private fun Modifier.numbers(width: Dp): Modifier = this.width(width * LocalDensity.current.fontScale.coerceAtLeast(1f))

/** "#  PLAYER  GP  PTS": the head of the table, for the running arena and for the results. Large text has no columns. */
@Composable
internal fun StandingsHead(modifier: Modifier = Modifier) {
    if (isLargeText()) return
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.buttonSmall)
            .rcEdges(RcTheme.colors.border, bottom = true)
            .clearAndSetSemantics {}
            .padding(horizontal = RcSpacing.cardPaddingCompact),
        Arrangement.spacedBy(RcSpacing.s8),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.numbers(32.dp)) { RcOverline("#") }
        Box(Modifier.weight(1f)) { RcOverline("Player") }
        Box(Modifier.numbers(32.dp), Alignment.CenterEnd) { RcOverline("GP") }
        Box(Modifier.numbers(40.dp), Alignment.CenterEnd) { RcOverline("Pts") }
    }
}

@Composable
internal fun StandingRowView(row: StandingRow, isMe: Boolean, onOpen: (Person) -> Unit, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    val opens = row.player.username != null
    val label = listOfNotNull(
        ArenaCopy.ordinal(row.rank),
        if (isMe) "You, ${row.player.displayName}" else row.player.displayName,
        ArenaCopy.points(row.score),
        ArenaCopy.games(row.games),
        ArenaCopy.FIRE.takeIf { row.fire },
    ).joinToString(", ")
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowMove)
            .background(if (isMe) colors.fill else colors.surface)
            .rcEdges(colors.borderSubtle, bottom = true)
            .clickable(enabled = opens) { onOpen(row.player) }
            .clearAndSetSemantics {
                contentDescription = label
                if (opens) {
                    role = Role.Button
                    onClick("open the profile") {
                        onOpen(row.player)
                        true
                    }
                }
            }
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s4),
        Arrangement.spacedBy(RcSpacing.s8),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.numbers(32.dp)) { Number(row.rank, RcTextRole.ButtonSecondary, colors.textSoft) }
        if (isLargeText()) {
            Column(Modifier.weight(1f)) {
                PlayerName(row, isMe)
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                    val sums = "${ArenaCopy.points(row.score)} · ${ArenaCopy.games(row.games)}"
                    RcText(sums, RcTextRole.Ui, Modifier.weight(1f, fill = false), color = colors.textSoft)
                    if (row.fire) RcTag("2×", tone = RcTone.Warn)
                }
            }
        } else {
            Row(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s12), Alignment.CenterVertically) {
                PersonAvatar(row.player, size = RcSize.avatarXS)
                PlayerName(row, isMe, Modifier.weight(1f, fill = false), maxLines = 1)
                if (row.fire) RcTag("2×", tone = RcTone.Warn)
            }
            Box(Modifier.numbers(32.dp), Alignment.CenterEnd) { RcText("${row.games}", RcTextRole.ButtonSecondary, color = colors.textSoft, maxLines = 1) }
            Box(Modifier.numbers(40.dp), Alignment.CenterEnd) { Number(row.score, RcTextRole.Button, colors.text) }
        }
    }
}

@Composable
private fun PlayerName(row: StandingRow, isMe: Boolean, modifier: Modifier = Modifier, maxLines: Int = 2) = RcText(
    if (isMe) "${row.player.displayName} (you)" else row.player.displayName,
    if (isMe) RcTextRole.Button else RcTextRole.ButtonSecondary,
    modifier,
    color = RcTheme.colors.text,
    maxLines = maxLines,
)

/** A number that fades into the next one. */
@Composable
private fun Number(value: Int, role: RcTextRole, color: Color) {
    val reduce = RcTheme.reduceMotion
    AnimatedContent(
        value,
        transitionSpec = {
            if (reduce) EnterTransition.None togetherWith ExitTransition.None
            else fadeIn(RcMotion.fade.spec(false)) togetherWith fadeOut(RcMotion.fade.spec(false))
        },
        label = "number",
    ) { RcText("$it", role, color = color, maxLines = 1) }
}
