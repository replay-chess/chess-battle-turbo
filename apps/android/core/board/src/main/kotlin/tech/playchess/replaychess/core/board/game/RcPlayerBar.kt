package tech.playchess.replaychess.core.board.game

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcCountdown
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * Who sits on one side of the board.
 *
 * @param rating as it is shown: "1184", "1184?" while it is provisional, "≈1400" for a bot
 * @param playsAs the player of the real game whose side it is: "· as Morphy", whole or not at all
 * @param seed the reference id: it decides the colours of the avatar
 * @param initials what the avatar shows instead of the first letters of the name: "?" for somebody who is not known yet
 */
@Immutable
data class RcPlayer(
    val name: String,
    val rating: String? = null,
    val playsAs: String? = null,
    val picture: Painter? = null,
    val seed: String = name,
    val style: RcAvatarStyle = RcAvatarStyle.Gradient,
    val initials: String? = null,
)

/**
 * The line under a player's name.
 *
 * @param isWarning amber: "Low time", "Disconnected"
 * @param pulses a dot that fades in and out before the text: "Thinking"
 */
@Immutable
data class RcPlayerNote(val text: String, val isWarning: Boolean = false, val pulses: Boolean = false)

/** The tag in a player's bar after the game. */
enum class RcPlayerOutcome(internal val title: String, internal val tone: RcTone) {
    Won("Won", RcTone.Good),
    Lost("Lost", RcTone.Bad),
    Draw("Draw", RcTone.Neutral),
}

/** Someone who lost the connection. The game waits until [until], a moment of `SystemClock.elapsedRealtime()`. */
@Immutable
data class RcPlayerAway(val until: Long, val totalMillis: Long = 30_000)

/** The edge of a bar at which the board lies. */
enum class BoardEdge { Top, Bottom }

/**
 * One player beside the board.
 *
 * @param boardEdge [BoardEdge.Bottom] for the bar above the board. The line of the side to move lies there
 * @param isDimmed the player is not connected; [away] does it too
 * @param clockLabel for TalkBack
 * @param compact on a stage 620 tall or less
 * @param accessory stands before the clock, for example [RcEvalBar]
 */
@Composable
fun RcPlayerBar(
    player: RcPlayer,
    boardEdge: BoardEdge,
    modifier: Modifier = Modifier,
    note: RcPlayerNote? = null,
    outcome: RcPlayerOutcome? = null,
    away: RcPlayerAway? = null,
    isDimmed: Boolean = false,
    isToMove: Boolean = false,
    clock: RcClockFace? = null,
    clockLabel: String = "${player.name}’s clock",
    compact: Boolean = false,
    accessory: @Composable () -> Unit = {},
) {
    RcChromeFontScale {
        val height = if (compact) RcSize.playerBarCompact else RcSize.playerBar
        BoxWithConstraints(
            modifier
                .fillMaxWidth()
                .heightIn(min = height)
                .rcEdges(
                    if (isToMove) RcTheme.colors.accent else Color.Transparent,
                    top = boardEdge == BoardEdge.Top,
                    bottom = boardEdge == BoardEdge.Bottom,
                    width = RcStroke.rule,
                )
                .testTag(if (boardEdge == BoardEdge.Bottom) "player-top" else "player-bottom")
                .semantics { isTraversalGroup = true },
        ) {
            val narrow = maxWidth < NarrowBar
            Row(
                Modifier
                    .heightIn(min = height)
                    .padding(horizontal = if (narrow) RcSpacing.s8 else RcSpacing.screenMargin, vertical = RcSpacing.s2),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Who(player, note, outcome, narrow, Modifier.weight(1f).alpha(if (isDimmed || away != null) RcOpacity.disconnected else 1f))
                if (away != null) AwayChip(away)
                accessory()
                if (outcome != null && !narrow) RcTag(outcome.title, Modifier.clearAndSetSemantics { }, tone = outcome.tone)
                if (clock != null) RcClock(clock, clockLabel, compact = compact, narrow = narrow)
            }
        }
    }
}

/** Below this the avatar and the result go, and the clock shrinks. */
private val NarrowBar = 300.dp

@Composable
private fun Who(player: RcPlayer, note: RcPlayerNote?, outcome: RcPlayerOutcome?, narrow: Boolean, modifier: Modifier) {
    Row(
        modifier.clearAndSetSemantics {
            contentDescription = listOfNotNull(player.name, player.rating, player.playsAs?.let { "as $it" }, note?.text, outcome?.title).joinToString(", ")
        },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!narrow) RcAvatarView(player.initials ?: player.name, seed = player.seed, picture = player.picture, size = RcSize.avatarS, style = player.style)
        Column {
            NameLine(player)
            if (note != null) {
                val color = if (note.isWarning) RcTheme.colors.warn else RcTheme.colors.textSoft
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
                    if (note.pulses) PulsingDot(color)
                    RcText(note.text, RcTextRole.Rating, color = color, maxLines = 1)
                }
            }
        }
    }
}

/**
 * The rating is never cut, "as Morphy" is there as a whole or not at all, and the name takes what is left. When that is
 * too little for a name, the rating goes too.
 */
@Composable
private fun NameLine(player: RcPlayer) {
    val soft = RcTheme.colors.textSoft
    Layout(
        content = {
            RcText(player.name, RcTextRole.ButtonSecondary, color = RcTheme.colors.text, maxLines = 1)
            player.rating?.let { RcText(it, RcTextRole.Rating, color = soft, maxLines = 1, softWrap = false) }
            player.playsAs?.let { RcText("· as $it", RcTextRole.Rating, color = soft, maxLines = 1, softWrap = false) }
        },
    ) { measurables, constraints ->
        val gap = RcSpacing.s6.roundToPx()
        val rest = measurables.drop(1).map { it.measure(Constraints()) }
        val wanted = measurables.first().maxIntrinsicWidth(Constraints.Infinity)
        val everythingFits = wanted + rest.sumOf { it.width + gap } <= constraints.maxWidth
        val rating = if (everythingFits || player.playsAs == null) rest else rest.dropLast(1)
        val left = constraints.maxWidth - rating.sumOf { it.width + gap }
        val shown = if (left < minOf(wanted, ShortestName.roundToPx())) emptyList() else rating
        val room = (constraints.maxWidth - shown.sumOf { it.width + gap }).coerceAtLeast(0)
        val name = measurables.first().measure(Constraints(maxWidth = minOf(room, wanted)))
        val line = name[FirstBaseline]
        layout(constraints.constrainWidth(name.width + shown.sumOf { it.width + gap }), name.height) {
            name.place(0, 0)
            var x = name.width
            shown.forEach { part ->
                x += gap
                part.place(x, line - part[FirstBaseline])
                x += part.width
            }
        }
    }
}

private val ShortestName = 64.dp

/** A dot of 7 that fades in and out. */
@Composable
internal fun PulsingDot(color: Color, modifier: Modifier = Modifier) {
    val pulse = RcMotion.pulse
    val dot = modifier.size(7.dp)
    if (RcTheme.reduceMotion) {
        Spacer(dot.background(color, CircleShape))
        return
    }
    val alpha = rememberInfiniteTransition(label = "pulse").animateFloat(
        1f,
        pulse.fromAlpha,
        infiniteRepeatable(tween(pulse.durationMillis / 2, easing = pulse.easing), RepeatMode.Reverse),
        label = "pulse",
    )
    Spacer(dot.graphicsLayer { this.alpha = alpha.value }.background(color, CircleShape))
}

/** "0:24" in an amber ring: how long the game waits for a player who is gone. */
@Composable
private fun AwayChip(away: RcPlayerAway) {
    val colors = RcTheme.colors
    Box(
        Modifier
            .background(colors.surface)
            .border(RcStroke.hairline, colors.warn.copy(alpha = 0.45f))
            .padding(start = RcSpacing.s2, top = RcSpacing.s2, end = RcSpacing.s8, bottom = RcSpacing.s2),
    ) {
        RcCountdown(away.until, away.totalMillis, size = RcSize.ringChip, color = colors.warn, digits = RcTextRole.Rating, gap = RcSpacing.s6)
    }
}

/** The bar while the game loads. */
@Composable
fun RcPlayerBarSkeleton(modifier: Modifier = Modifier, compact: Boolean = false) {
    RcSkeletonRegion(modifier) {
        Row(
            Modifier.fillMaxWidth().height(if (compact) RcSize.playerBarCompact else RcSize.playerBar).padding(horizontal = RcSpacing.screenMargin),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcSkeleton(Modifier.size(RcSize.avatarS), circle = true)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcSkeleton(Modifier.size(120.dp, 12.dp))
                RcSkeleton(Modifier.size(72.dp, 10.dp))
            }
            RcSkeleton(Modifier.size(RcSize.clockMinWidth, 34.dp))
        }
    }
}
