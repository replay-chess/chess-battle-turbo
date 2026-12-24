package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Shows [toast] at the bottom of its place, one at a time: it comes in from below, counts down and leaves. A swipe to a side
 * closes it at once. TalkBack gives people more time.
 */
@Composable
fun RcToastHost(toast: RcToast?, onClose: () -> Unit, modifier: Modifier = Modifier, maxWidth: Dp = RcSize.toastMaxWidth) {
    var last by remember { mutableStateOf(toast) }
    if (toast != null) last = toast
    val reduce = RcTheme.reduceMotion
    val rise = with(LocalDensity.current) { RcMotion.inBottom.fromY.roundToPx() }
    AnimatedVisibility(
        visible = toast != null,
        modifier = modifier,
        enter = fadeIn(RcMotion.inBottom.spec(reduce)) +
            slideInVertically(RcMotion.inBottom.spec(reduce)) { if (reduce) 0 else rise },
        exit = fadeOut(RcMotion.fade.spec(reduce)),
    ) {
        last?.let { shown -> key(shown) { TimedToast(shown, onClose, maxWidth) } }
    }
}

@Composable
private fun TimedToast(toast: RcToast, onClose: () -> Unit, maxWidth: Dp) {
    val close by rememberUpdatedState(onClose)
    val millis = LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
        originalTimeoutMillis = toast.kind.millis,
        containsIcons = true,
        containsText = true,
        containsControls = toast.actionLabel != null,
    ) ?: toast.kind.millis
    val left = remember { Animatable(1f) }
    val drag = remember { Animatable(0f) }
    var dragging by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        left.animateTo(0f, tween(millis.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), easing = LinearEasing))
    }
    // Its own clock: with animations switched off the bar above ends at once.
    LaunchedEffect(dragging) {
        if (dragging) return@LaunchedEffect
        delay(millis)
        close()
    }
    var width by remember { mutableIntStateOf(1) }
    RcToastCard(
        toast,
        Modifier
            .offset { IntOffset(drag.value.roundToInt(), 0) }
            .draggable(
                rememberDraggableState { by -> scope.launch { drag.snapTo(drag.value + by) } },
                Orientation.Horizontal,
                onDragStarted = { dragging = true },
                onDragStopped = { velocity ->
                    dragging = false
                    if (abs(drag.value) > width * DISMISS_SHARE || abs(velocity) > DISMISS_SPEED) {
                        val end = if (drag.value + velocity > 0) width * 1.2f else -width * 1.2f
                        drag.animateTo(end, RcMotion.fade.spec(false))
                        close()
                    } else {
                        drag.animateTo(0f, RcMotion.fade.spec(false))
                    }
                },
            )
            .drawWithContent {
                width = size.width.toInt().coerceAtLeast(1)
                drawContent()
            },
        timeLeft = { left.value },
        onClose = onClose,
        maxWidth = maxWidth,
    )
}

private const val DISMISS_SHARE = 0.35f
private const val DISMISS_SPEED = 1500f

/** The drawing of a toast. [timeLeft] 1 to 0 is the bar at its bottom. */
@Composable
fun RcToastCard(
    toast: RcToast,
    modifier: Modifier = Modifier,
    timeLeft: () -> Float = { 1f },
    onClose: () -> Unit = {},
    maxWidth: Dp = RcSize.toastMaxWidth,
) {
    val colors = RcTheme.colors
    val timer = colors.toastTimer
    val still = RcTheme.reduceMotion
    val (icon, tint) = toast.kind.look(colors)
    Row(
        modifier
            .widthIn(max = maxWidth)
            .fillMaxWidth()
            .rcShadow(RcShadows.toast)
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .drawWithContent {
                drawContent()
                if (!still) {
                    val edge = RcStroke.hairline.toPx()
                    val line = RcStroke.rule.toPx()
                    drawRect(timer, Offset(edge, size.height - edge - line), Size((size.width - 2 * edge) * timeLeft(), line))
                }
            }
            .semantics(mergeDescendants = false) {
                liveRegion = if (toast.kind == RcToastKind.Error) LiveRegionMode.Assertive else LiveRegionMode.Polite
                dismiss {
                    onClose()
                    true
                }
            }
            .heightIn(min = RcSize.toastMinHeight)
            .padding(start = 14.dp, end = if (toast.actionLabel == null) 14.dp else RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcIconImage(icon, tint = tint)
        RcText(toast.text, RcTextRole.ButtonSecondary, Modifier.weight(1f).padding(vertical = RcSpacing.s8), color = colors.text)
        toast.actionLabel?.let { label ->
            Box(Modifier.padding(horizontal = RcSpacing.s12)) {
                RcButton(
                    label,
                    {
                        toast.onAction?.invoke()
                        onClose()
                    },
                    variant = RcButtonVariant.Text,
                )
            }
        }
    }
}

private fun RcToastKind.look(colors: RcColors): Pair<RcIcon, Color> = when (this) {
    RcToastKind.Success -> RcIcon.Selected to colors.good
    RcToastKind.Info -> RcIcon.Info to colors.text
    RcToastKind.Warning -> RcIcon.Offline to colors.warn
    RcToastKind.Error -> RcIcon.StatusWarn to colors.bad
    RcToastKind.Achievement -> RcIcon.Tournaments to colors.accent
    RcToastKind.Undo -> RcIcon.Undo to colors.text
}

/** What a banner is about. */
enum class RcBannerTone(internal val tone: RcTone, internal val icon: RcIcon) {
    Info(RcTone.Neutral, RcIcon.Info),
    Good(RcTone.Good, RcIcon.StatusGood),
    Warn(RcTone.Warn, RcIcon.StatusWarn),
    Bad(RcTone.Bad, RcIcon.StatusWarn),
}

/** A bar over the whole width at the top of a screen, with at most one thing to do. */
@Composable
fun RcBanner(
    text: String,
    modifier: Modifier = Modifier,
    tone: RcBannerTone = RcBannerTone.Info,
    icon: RcIcon = tone.icon,
    actionLabel: String? = null,
    onAction: () -> Unit = {},
    onClose: (() -> Unit)? = null,
) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.button)
            .background(if (tone == RcBannerTone.Info) colors.surface else tone.tone.background(colors))
            .rcEdges(if (tone == RcBannerTone.Info) colors.border else tone.tone.border(colors), top = true, bottom = true)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(start = 14.dp, end = if (onClose == null) 14.dp else 0.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcIconImage(icon, tint = if (tone == RcBannerTone.Info) colors.textSoft else tone.tone.content(colors))
        RcText(text, RcTextRole.Ui, Modifier.weight(1f).padding(vertical = 10.dp), color = colors.text)
        if (actionLabel != null) RcButton(actionLabel, onAction, variant = RcButtonVariant.Text)
        if (onClose != null) RcIconButton(RcIcon.Close, "Close", small = false, iconSize = RcSize.iconControl, onClick = onClose)
    }
}

/** A framed remark between other content. */
@Composable
fun RcNote(
    text: String,
    modifier: Modifier = Modifier,
    tone: RcBannerTone = RcBannerTone.Info,
    title: String? = null,
    icon: RcIcon? = tone.icon,
    action: (@Composable () -> Unit)? = null,
) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .background(if (tone == RcBannerTone.Info) colors.surface else tone.tone.background(colors))
            .border(RcStroke.hairline, if (tone == RcBannerTone.Info) colors.border else tone.tone.border(colors))
            .padding(horizontal = 14.dp, vertical = RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (icon != null) {
            RcLeadingIcon(
                icon,
                beside = if (title != null) RcTextRole.Button else RcTextRole.Ui,
                tint = if (tone == RcBannerTone.Info) colors.textSoft else tone.tone.content(colors),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            if (title != null) RcText(title, RcTextRole.Button, color = colors.text)
            RcText(text, RcTextRole.ButtonSecondary, color = if (title == null) colors.text else colors.textSoft)
            action?.invoke()
        }
    }
}
