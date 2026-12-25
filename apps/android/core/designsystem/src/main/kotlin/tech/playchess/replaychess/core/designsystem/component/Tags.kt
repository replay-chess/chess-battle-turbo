package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The words say what is meant; the colour only supports them. */
enum class RcTone { Neutral, Good, Warn, Bad, Ink }

enum class RcTagStyle {
    /** A line around the text, at 10. */
    Small,

    /** The same at 11. */
    Medium,

    /** At least 28 high with a tinted background. */
    Tint,

    /** At least 28 high, a value in normal letters: "Accuracy 84". */
    Metric,
}

/** A short label that cannot be pressed: "Due", "Trial · 5 days left". */
@Composable
fun RcTag(
    text: String,
    modifier: Modifier = Modifier,
    tone: RcTone = RcTone.Neutral,
    style: RcTagStyle = RcTagStyle.Small,
    icon: RcIcon? = null,
) {
    val colors = RcTheme.colors
    val content = if (style == RcTagStyle.Metric && tone == RcTone.Neutral) colors.text else tone.content(colors)
    val tall = style == RcTagStyle.Tint || style == RcTagStyle.Metric
    val fill = when {
        tone == RcTone.Ink -> colors.accent
        !tall -> Color.Transparent
        tone == RcTone.Neutral -> if (style == RcTagStyle.Metric) colors.surface else colors.fill
        else -> tone.background(colors)
    }
    Row(
        modifier
            .background(fill)
            .border(RcStroke.hairline, tone.border(colors))
            .then(if (tall) Modifier.heightIn(min = RcSize.tagMinHeightTint) else Modifier)
            .padding(
                horizontal = when (style) {
                    RcTagStyle.Small -> 6.dp
                    RcTagStyle.Medium -> 8.dp
                    else -> 10.dp
                },
                vertical = RcSpacing.s2,
            ),
        horizontalArrangement = Arrangement.spacedBy(if (style == RcTagStyle.Small) 4.dp else 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) RcIconImage(icon, size = RcSize.iconTag, weight = RcIconWeight.Bold, tint = content)
        val role = when (style) {
            RcTagStyle.Small, RcTagStyle.Tint -> RcTextRole.Tag
            RcTagStyle.Medium -> RcTextRole.TagMedium
            RcTagStyle.Metric -> RcTextRole.Rating
        }
        RcText(text, role, color = content, maxLines = 1)
    }
}

internal fun RcTone.content(colors: RcColors): Color = when (this) {
    RcTone.Neutral -> colors.textSoft
    RcTone.Good -> colors.good
    RcTone.Warn -> colors.warn
    RcTone.Bad -> colors.bad
    RcTone.Ink -> colors.onAccent
}

internal fun RcTone.border(colors: RcColors): Color = when (this) {
    RcTone.Neutral -> colors.borderStrong
    RcTone.Good -> colors.goodBorder
    RcTone.Warn -> colors.warnBorder
    RcTone.Bad -> colors.badBorder
    RcTone.Ink -> colors.accent
}

internal fun RcTone.background(colors: RcColors): Color = when (this) {
    RcTone.Neutral -> colors.fill
    RcTone.Good -> colors.goodBackground
    RcTone.Warn -> colors.warnBackground
    RcTone.Bad -> colors.badBackground
    RcTone.Ink -> colors.accent
}

/** A number on a tab or a row, at most "99+". Hidden from TalkBack: put the number into the label of the control. */
@Composable
fun RcCountBadge(count: Int, modifier: Modifier = Modifier) {
    if (count <= 0) return
    val colors = RcTheme.colors
    Box(
        modifier
            .background(colors.accent, CircleShape)
            .sizeIn(minWidth = RcSize.countBadge, minHeight = RcSize.countBadge)
            .padding(horizontal = RcSpacing.s4)
            .clearAndSetSemantics { },
        contentAlignment = Alignment.Center,
    ) {
        RcText(if (count > MAX_COUNT) "$MAX_COUNT+" else count.toString(), RcTextRole.Tag, color = colors.onAccent, maxLines = 1)
    }
}

private const val MAX_COUNT = 99

/** The app says "Offline" above this screen. The chip of the screen itself then draws nothing: once is enough. */
val LocalOfflineIsSaid: ProvidableCompositionLocal<Boolean> = compositionLocalOf { false }

/** "Offline" while there is no connection, then "Back online" for 4 seconds. Otherwise nothing. See [LocalOfflineIsSaid]. */
@Composable
fun RcOfflineChip(online: Boolean, modifier: Modifier = Modifier) {
    val isSaid = LocalOfflineIsSaid.current
    var wasOffline by remember { mutableStateOf(!online && !isSaid) }
    var showsBack by remember { mutableStateOf(false) }
    LaunchedEffect(online, isSaid) {
        if (isSaid) {
            wasOffline = false
            showsBack = false
        } else if (!online) {
            wasOffline = true
            showsBack = false
        } else if (wasOffline) {
            wasOffline = false
            showsBack = true
            delay(BACK_ONLINE_MILLIS)
            showsBack = false
        }
    }
    val reduce = RcTheme.reduceMotion
    AnimatedVisibility(
        visible = !isSaid && (!online || showsBack),
        modifier = modifier.semantics { liveRegion = LiveRegionMode.Polite },
        enter = fadeIn(RcMotion.fade.spec(reduce)),
        exit = fadeOut(RcMotion.fade.spec(reduce)),
    ) {
        if (online) {
            RcTag("Back online", tone = RcTone.Good, style = RcTagStyle.Tint, icon = RcIcon.Online)
        } else {
            RcTag("Offline", tone = RcTone.Warn, style = RcTagStyle.Tint, icon = RcIcon.Offline)
        }
    }
}

private const val BACK_ONLINE_MILLIS = 4_000L
