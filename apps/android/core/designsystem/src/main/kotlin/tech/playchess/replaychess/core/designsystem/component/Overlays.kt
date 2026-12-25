package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcToasts
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** How high a sheet is. It is never higher than 90 % of the window. */
enum class RcSheetHeight(internal val share: Float?) {
    /** As high as its content. */
    Auto(null),
    Sixty(0.6f),
    Ninety(0.9f),
}

/**
 * The square bottom sheet: a line on top, a grabber, a title in capitals and a close button. Drag it down, tap beside it
 * or go back to close it.
 *
 * @param footer stays at the bottom while the content scrolls
 * @param scrolls false when [content] scrolls itself, as a lazy list does
 * @param padded false: [content] gets the whole width and keeps clear of the edges and the navigation bar itself
 * @param dismissible false: only the buttons in it close it
 * @param open false: it slides away, and [onGone] is called when it is gone. Take it out of the composition then
 */
@Composable
fun RcSheet(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    title: String? = null,
    height: RcSheetHeight = RcSheetHeight.Auto,
    scrolls: Boolean = true,
    padded: Boolean = true,
    dismissible: Boolean = true,
    open: Boolean = true,
    onGone: () -> Unit = {},
    footer: (@Composable ColumnScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    val state = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val gone by rememberUpdatedState(onGone)
    LaunchedEffect(open) {
        if (!open) {
            state.hide()
            gone()
        }
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        modifier = modifier,
        sheetState = state,
        sheetGesturesEnabled = dismissible,
        sheetMaxWidth = RcSize.maxBoardReview,
        shape = RectangleShape,
        containerColor = colors.surface,
        contentColor = colors.text,
        scrimColor = colors.scrim,
        dragHandle = null,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = dismissible,
            shouldDismissOnClickOutside = dismissible,
            isAppearanceLightStatusBars = !colors.isDark,
            isAppearanceLightNavigationBars = !colors.isDark,
        ),
    ) {
        Box {
            RcSheetFrame(
                title = title,
                onClose = if (dismissible) ({ scope.launch { state.hide() }.invokeOnCompletion { onDismiss() } }) else null,
                height = height,
                scrolls = scrolls,
                padded = padded,
                footer = footer,
                content = content,
            )
            // The sheet is a window over the one that shows them otherwise.
            LocalRcToasts.current?.let { toasts ->
                RcToastHost(toasts, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(RcSpacing.s16))
            }
        }
    }
}

/** What is drawn inside a sheet, without the behaviour. */
@Composable
fun RcSheetFrame(
    title: String?,
    onClose: (() -> Unit)?,
    modifier: Modifier = Modifier,
    height: RcSheetHeight = RcSheetHeight.Auto,
    scrolls: Boolean = true,
    padded: Boolean = true,
    footer: (@Composable ColumnScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    val size = height.share?.let { Modifier.height(window * it) } ?: Modifier.withinWindow(MAX_SHEET)
    Column(
        modifier
            .then(size)
            .fillMaxWidth()
            .background(colors.surface)
            .rcEdges(colors.border, top = true)
            .semantics { if (title != null) paneTitle = title },
    ) {
        // A grabber promises that the sheet can be pulled down.
        if (onClose != null) {
            Box(
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(top = RcSpacing.s8)
                    .size(RcSize.grabberWidth, RcSize.grabberHeight)
                    .background(colors.borderStrong, CircleShape),
            )
        }
        if (title != null || onClose != null) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = RcSize.touchTarget).padding(start = RcSpacing.sheetPadding, end = RcSpacing.s4),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcOverline(title.orEmpty(), Modifier.weight(1f), heading = title != null)
                if (onClose != null) {
                    // 36 drawn in a 48 place, so that its touch target does not leave the sheet.
                    Box(Modifier.size(RcSize.touchTarget), contentAlignment = Alignment.Center) {
                        RcIconButton(RcIcon.Close, "Close", small = true, onClick = onClose)
                    }
                }
            }
        }
        Column(
            Modifier
                .weight(1f, fill = height != RcSheetHeight.Auto)
                .then(if (scrolls) Modifier.verticalScroll(rememberScrollState()) else Modifier)
                .then(if (footer == null && scrolls && padded) Modifier.navigationBarsPadding().imePadding() else Modifier)
                .then(
                    if (padded) {
                        Modifier.padding(
                            start = RcSpacing.sheetPadding,
                            end = RcSpacing.sheetPadding,
                            // The close button stands above.
                            top = if (title == null && onClose == null) RcSpacing.s16 else RcSpacing.s4,
                            bottom = RcSpacing.sheetPadding,
                        )
                    } else {
                        Modifier
                    },
                ),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
            content = content,
        )
        if (footer != null) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .rcEdges(colors.border, top = true)
                    .navigationBarsPadding()
                    .imePadding()
                    .padding(RcSpacing.sheetPadding),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                content = footer,
            )
        }
    }
}

private const val MAX_SHEET = 0.9f

/** A question over the screen. Features open it with `LocalRcOverlays.current.dialog(…)`; the shell draws it. */
@Composable
fun RcDialogWindow(dialog: RcDialog, onClose: () -> Unit) {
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
        RcDialogCard(
            title = dialog.title,
            text = dialog.text,
            confirmLabel = dialog.confirmLabel,
            onConfirm = {
                onClose()
                dialog.onConfirm()
            },
            modifier = Modifier.padding(RcSpacing.s16),
            dismissLabel = dialog.dismissLabel,
            onDismiss = dismiss,
            destructive = dialog.destructive,
        )
    }
}

/** The drawing of a dialog. */
@Composable
fun RcDialogCard(
    title: String,
    text: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    modifier: Modifier = Modifier,
    dismissLabel: String? = "Cancel",
    onDismiss: () -> Unit = {},
    destructive: Boolean = false,
    loading: Boolean = false,
) {
    val colors = RcTheme.colors
    Column(
        modifier
            .withinWindow()
            .widthIn(max = RcSize.dialogMaxWidth)
            .fillMaxWidth()
            .rcShadow(RcShadows.modal)
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .semantics { paneTitle = title },
    ) {
        Column(
            Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(RcSpacing.dialogPadding),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            RcText(title, RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
            RcText(text, RcTextRole.Body, color = colors.textSoft)
        }
        RcButtonRow(
            Modifier
                .fillMaxWidth()
                .rcEdges(colors.border, top = true)
                .padding(horizontal = RcSpacing.dialogPadding, vertical = DialogFooter),
            equal = false,
        ) {
            if (dismissLabel != null) RcButton(dismissLabel, onDismiss, variant = RcButtonVariant.Secondary)
            RcButton(
                confirmLabel,
                onConfirm,
                variant = if (destructive) RcButtonVariant.Danger else RcButtonVariant.Primary,
                loading = loading,
            )
        }
    }
}

private val DialogFooter = 14.dp

/** One line of an [RcMenu]. */
class RcMenuItem(
    val label: String,
    val icon: RcIcon? = null,
    /** Not null: one of several choices. True: the chosen one, with a check. */
    val checked: Boolean? = null,
    /** In red, at the end of the menu. */
    val destructive: Boolean = false,
    val enabled: Boolean = true,
    /** A line above it. */
    val startsGroup: Boolean = false,
    val onClick: () -> Unit,
)

/** A menu at the control it stands next to in the same box: below it, or above when there is no room. */
@Composable
fun RcMenu(expanded: Boolean, onDismiss: () -> Unit, items: List<RcMenuItem>, modifier: Modifier = Modifier, alignEnd: Boolean = false) {
    val shown = remember { MutableTransitionState(false) }
    shown.targetState = expanded
    if (!shown.currentState && !shown.targetState) return
    val gap = with(LocalDensity.current) { RcSpacing.s4.roundToPx() }
    val margin = with(LocalDensity.current) { ShadowRoom.roundToPx() }
    val place = remember(alignEnd, gap, margin) { MenuPlace(alignEnd, gap, margin) }
    val reduce = RcTheme.reduceMotion
    Popup(
        popupPositionProvider = place,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = true, clippingEnabled = false),
    ) {
        val open = rememberTransition(shown, label = "menu")
        val share by open.animateFloat({ RcMotion.pop.spec(reduce) }, label = "open") { if (it) 1f else 0f }
        RcMenuCard(
            items,
            modifier
                .graphicsLayer {
                    alpha = share
                    if (!reduce) {
                        val scale = RcMotion.pop.fromScale + (1 - RcMotion.pop.fromScale) * share
                        scaleX = scale
                        scaleY = scale
                        transformOrigin = TransformOrigin(if (alignEnd) 1f else 0f, 0f)
                    }
                }
                .padding(ShadowRoom),
            onDismiss,
        )
    }
}

/** The drawing of a menu. */
@Composable
fun RcMenuCard(items: List<RcMenuItem>, modifier: Modifier = Modifier, onDismiss: () -> Unit = {}) {
    val colors = RcTheme.colors
    Column(
        modifier
            .withinWindow()
            .rcShadow(RcShadows.pop)
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .padding(RcStroke.hairline)
            .width(IntrinsicSize.Max)
            .widthIn(min = RcSize.menuMinWidth, max = MenuMaxWidth)
            .verticalScroll(rememberScrollState()),
    ) {
        items.forEach { item ->
            if (item.startsGroup) RcDivider(color = colors.borderSubtle)
            val ink = when {
                !item.enabled -> colors.textDisabled
                item.destructive -> colors.bad
                else -> colors.text
            }
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = RcSize.menuItem)
                    .clickable(enabled = item.enabled, role = if (item.checked != null) Role.RadioButton else Role.Button) {
                        onDismiss()
                        item.onClick()
                    }
                    .semantics { if (item.checked != null) selected = item.checked }
                    .padding(horizontal = RcSpacing.s12, vertical = RcSpacing.s4),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (item.icon != null) RcIconImage(item.icon, tint = if (item.destructive) ink else colors.textSoft)
                RcText(item.label, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = ink)
                if (item.checked == true) RcIconImage(RcIcon.Selected, tint = colors.accent)
            }
        }
    }
}

private val MenuMaxWidth = 320.dp

/** Space for the shadow inside the popup window. */
private val ShadowRoom = 24.dp

private class MenuPlace(private val alignEnd: Boolean, private val gap: Int, private val margin: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val width = popupContentSize.width - 2 * margin
        val height = popupContentSize.height - 2 * margin
        val wanted = if (alignEnd) anchorBounds.right - width else anchorBounds.left
        val x = wanted.coerceIn(gap, (windowSize.width - width - gap).coerceAtLeast(gap))
        val below = anchorBounds.bottom + gap
        val above = anchorBounds.top - gap - height
        val y = if (below + height <= windowSize.height || above < 0) below else above
        return IntOffset(x - margin, y - margin)
    }
}

/** The explanation of a screen behind an info button. It opens as a small sheet. */
@Composable
fun RcInfoButton(title: String, text: String, modifier: Modifier = Modifier, label: String = "About This Page") {
    var open by remember { mutableStateOf(false) }
    RcIconButton(RcIcon.Info, label, modifier, small = true, on = false) { open = true }
    if (open) {
        RcSheet(onDismiss = { open = false }, title = title) {
            RcText(text, RcTextRole.Body, color = RcTheme.colors.text)
        }
    }
}
