package tech.playchess.replaychess.shell

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Draws the toast, the dialog and the sheet of [OverlayState]. */
@Composable
internal fun BoxScope.OverlayHost(state: OverlayState, aboveTabs: Boolean) {
    // Kept while it fades out.
    var last by remember { mutableStateOf(state.toast) }
    state.toast?.let { last = it }
    val reduce = RcTheme.reduceMotion
    AnimatedVisibility(
        visible = state.toast != null,
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .navigationBarsPadding()
            .imePadding()
            .padding(bottom = if (aboveTabs) TabBarHeight + RcSpacing.s8 else RcSpacing.s16)
            .padding(horizontal = RcSpacing.screenMargin),
        enter = if (reduce) {
            fadeIn(RcMotion.inBottom.spec(true))
        } else {
            fadeIn(RcMotion.inBottom.spec(false)) + slideInVertically(RcMotion.inBottom.spec(false)) { it / 4 }
        },
        exit = fadeOut(RcMotion.fade.spec(reduce)),
    ) {
        last?.let { ToastCard(it, onClose = { state.closeToast(it) }) }
    }
    state.dialog?.let { dialog -> DialogCard(dialog, onClose = state::closeDialog) }
    state.sheet?.let { sheet -> AppSheet(sheet.title, onClose = state::closeSheet, content = sheet.content) }
}

@Composable
private fun ToastCard(shown: OverlayState.ShownToast, onClose: () -> Unit) {
    val toast = shown.toast
    val colors = RcTheme.colors
    val accessibility = LocalAccessibilityManager.current
    val millis = accessibility?.calculateRecommendedTimeoutMillis(
        originalTimeoutMillis = shown.millis,
        containsIcons = true,
        containsText = true,
        containsControls = toast.actionLabel != null,
    ) ?: shown.millis
    val left = remember(shown.number) { Animatable(1f) }
    LaunchedEffect(shown.number) {
        left.animateTo(0f, tween(millis.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), easing = LinearEasing))
    }
    LaunchedEffect(shown.number) {
        delay(millis)
        onClose()
    }
    Column(
        Modifier
            .widthIn(max = RcSize.toastMaxWidth)
            .fillMaxWidth()
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .semantics { liveRegion = if (toast.kind == RcToastKind.Error) LiveRegionMode.Assertive else LiveRegionMode.Polite },
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = RcSize.toastMinHeight).padding(start = RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            val (icon, tint) = toast.kind.look(colors)
            Icon(painterResource(icon.res()), null, Modifier.size(RcSize.iconControl), tint)
            Text(
                toast.text,
                Modifier.weight(1f).padding(vertical = RcSpacing.s12),
                color = colors.text,
                style = RcTheme.type.buttonSecondary,
            )
            if (toast.actionLabel != null) {
                TextAction(toast.actionLabel.orEmpty(), colors.accent) {
                    toast.onAction?.invoke()
                    onClose()
                }
            } else {
                Box(Modifier.size(RcSpacing.s4))
            }
        }
        if (!RcTheme.reduceMotion) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(RcStroke.rule)
                    .graphicsLayer {
                        scaleX = left.value
                        transformOrigin = TransformOrigin(0f, 0.5f)
                    }
                    .background(colors.toastTimer),
            )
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

@Composable
private fun DialogCard(dialog: RcDialog, onClose: () -> Unit) {
    val colors = RcTheme.colors
    val dismiss = {
        onClose()
        dialog.onDismiss()
    }
    Dialog(
        onDismissRequest = dismiss,
        properties = DialogProperties(
            dismissOnBackPress = dialog.dismissible,
            dismissOnClickOutside = dialog.dismissible,
            usePlatformDefaultWidth = false,
        ),
    ) {
        Column(
            Modifier
                .padding(RcSpacing.s16)
                .widthIn(max = RcSize.dialogMaxWidth)
                .fillMaxWidth()
                .background(colors.surface)
                .border(RcStroke.hairline, colors.borderStrong)
                .verticalScroll(rememberScrollState())
                .padding(RcSpacing.dialogPadding),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            Text(dialog.title, Modifier.semantics { heading() }, color = colors.text, style = RcTheme.type.heading)
            Text(dialog.text, color = colors.textSoft, style = RcTheme.type.body)
            Row(
                Modifier.fillMaxWidth().padding(top = RcSpacing.s12),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.targetGap, Alignment.End),
            ) {
                dialog.dismissLabel?.let { TextAction(it, colors.text, onClick = dismiss) }
                TextAction(
                    dialog.confirmLabel,
                    color = if (dialog.destructive) colors.onDanger else colors.onAccent,
                    background = if (dialog.destructive) colors.danger else colors.accent,
                ) {
                    onClose()
                    dialog.onConfirm()
                }
            }
        }
    }
}

@Composable
private fun TextAction(label: String, color: Color, background: Color = Color.Transparent, onClick: () -> Unit) = Box(
    Modifier
        .heightIn(min = RcSize.touchTarget)
        .background(background)
        .clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = RcSpacing.buttonPaddingPrimary),
    contentAlignment = Alignment.Center,
) {
    Text(label, color = color, style = RcTheme.type.button, maxLines = 1)
}
