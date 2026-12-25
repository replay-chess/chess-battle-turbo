package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

enum class RcButtonVariant {
    /** The one main action of a screen. */
    Primary,
    Secondary,

    /** Underlined text without a box. */
    Text,

    /** Cannot be undone. */
    Danger,
    DangerOutline,

    /** A small tool in a bar or a card header. */
    Control,
}

/** Drawn heights 36, 44 and 48. The touch target is always 48. */
enum class RcButtonSize(internal val height: Dp) {
    Small(RcSize.buttonSmall),
    Medium(RcSize.button),
    Large(RcSize.buttonLarge),
}

/**
 * @param on the button is a switch and it is on, or what it opened is open: accent fill ([RcButtonVariant.Secondary] and
 *   [RcButtonVariant.Control])
 * @param loading a spinner takes the place of the icon, the width stays, taps do nothing
 * @param loadingLabel text while loading. The button is wide enough for both texts from the start
 * @param description what TalkBack says instead of [label]
 */
@Composable
fun RcButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: RcButtonVariant = RcButtonVariant.Primary,
    size: RcButtonSize = RcButtonSize.Medium,
    icon: RcIcon? = null,
    trailingIcon: RcIcon? = null,
    enabled: Boolean = true,
    on: Boolean = false,
    loading: Boolean = false,
    loadingLabel: String? = null,
    description: String? = null,
) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val look = variant.look(RcTheme.colors, enabled, on, pressed && !loading)
    val fill by animateColorAsState(look.fill, RcMotion.press.spec(RcTheme.reduceMotion), label = "fill")
    val role = variant.role
    CompositionLocalProvider(LocalContentColor provides look.content) {
        Layout(
            modifier = modifier
                .heightIn(min = size.height)
                .background(fill)
                .then(if (look.border == Color.Transparent) Modifier else Modifier.border(RcStroke.hairline, look.border))
                .rcControl(source, onClick = { if (!loading) onClick() }, enabled = enabled)
                .semantics(mergeDescendants = true) {
                    if (description != null) contentDescription = description
                    if (on) selected = true
                    if (loading) stateDescription = loadingLabel ?: "Loading"
                }
                .padding(horizontal = variant.sidePadding, vertical = RcSpacing.s4),
            content = {
                ButtonFace(
                    Modifier.alpha(if (loading) 0f else 1f),
                    label = label,
                    role = role,
                    start = icon?.let { { RcIconImage(it) } },
                    end = trailingIcon?.let { { RcIconImage(it) } },
                    underline = variant == RcButtonVariant.Text,
                )
                if (loading || loadingLabel != null) {
                    ButtonFace(
                        Modifier.clearAndSetSemantics { },
                        label = loadingLabel ?: label,
                        role = role,
                        start = { RcSpinner(still = !loading) },
                    )
                }
                if (loading) RcSpinner()
            },
        ) { measurables, constraints ->
            val loose = constraints.copy(minWidth = 0, minHeight = 0)
            val face = measurables[0].measure(loose)
            val busy = measurables.getOrNull(1)?.measure(loose)
            // Keeps its size while loading: a label for that is there from the start, just not seen.
            val inner = constraints.constrainWidth(if (loadingLabel == null || busy == null) face.width else maxOf(face.width, busy.width))
            val height = constraints.constrainHeight(maxOf(face.height, busy?.height ?: 0))
            // A button that hugs a label without an icon has no room for the spinner beside it.
            val shown = if (busy != null && busy.width > inner) measurables.getOrNull(2)?.measure(loose) else busy
            layout(inner, height) {
                face.place((inner - face.width) / 2, (height - face.height) / 2)
                if (loading) shown?.place((inner - shown.width) / 2, (height - shown.height) / 2)
            }
        }
    }
}

@Composable
private fun ButtonFace(
    modifier: Modifier,
    label: String,
    role: RcTextRole,
    start: (@Composable () -> Unit)? = null,
    end: (@Composable () -> Unit)? = null,
    underline: Boolean = false,
) = Row(
    modifier,
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.iconLabelGap, Alignment.CenterHorizontally),
    verticalAlignment = Alignment.CenterVertically,
) {
    start?.invoke()
    if (underline) {
        RcUnderlinedText(label, role, Modifier.weight(1f, fill = false))
    } else {
        RcText(label, role, Modifier.weight(1f, fill = false), textAlign = TextAlign.Center, maxLines = 3)
    }
    end?.invoke()
}

private val RcButtonVariant.sidePadding: Dp
    get() = when (this) {
        RcButtonVariant.Primary, RcButtonVariant.Danger -> RcSpacing.buttonPaddingPrimary
        RcButtonVariant.Secondary, RcButtonVariant.DangerOutline -> RcSpacing.buttonPaddingSecondary
        RcButtonVariant.Control -> RcSpacing.buttonPaddingControl
        RcButtonVariant.Text -> 0.dp
    }

private val RcButtonVariant.role: RcTextRole
    get() = when (this) {
        RcButtonVariant.Primary, RcButtonVariant.Danger -> RcTextRole.Button
        RcButtonVariant.Control -> RcTextRole.Ui
        else -> RcTextRole.ButtonSecondary
    }

private class ButtonLook(val fill: Color, val content: Color, val border: Color = Color.Transparent)

private fun RcButtonVariant.look(colors: RcColors, enabled: Boolean, on: Boolean, pressed: Boolean): ButtonLook = when (this) {
    RcButtonVariant.Primary -> when {
        !enabled -> ButtonLook(colors.accentDisabled, colors.onAccent)
        pressed -> ButtonLook(colors.accentPressed, colors.onAccent)
        else -> ButtonLook(colors.accent, colors.onAccent)
    }
    RcButtonVariant.Danger -> when {
        !enabled -> ButtonLook(
            colors.danger.copy(alpha = RcOpacity.disabled),
            colors.onDanger.copy(alpha = RcOpacity.disabledDangerText),
        )
        pressed -> ButtonLook(colors.dangerPressed, colors.onDanger)
        else -> ButtonLook(colors.danger, colors.onDanger)
    }
    RcButtonVariant.Secondary, RcButtonVariant.Control -> when {
        !enabled -> ButtonLook(colors.surface, colors.textDisabled, colors.borderStrong)
        on -> ButtonLook(if (pressed) colors.accentPressed else colors.accent, colors.onAccent, colors.accent)
        else -> ButtonLook(if (pressed) colors.fill else colors.surface, colors.text, colors.borderStrong)
    }
    RcButtonVariant.DangerOutline -> when {
        !enabled -> ButtonLook(colors.surface, colors.textDisabled, colors.borderStrong)
        else -> ButtonLook(if (pressed) colors.badBackground else colors.surface, colors.bad, colors.badBorder)
    }
    RcButtonVariant.Text -> ButtonLook(Color.Transparent, if (enabled) colors.text else colors.textDisabled)
}

/** Text with a quiet line under it: 1 thick, 3 below the baseline, a quarter of the text colour. */
@Composable
internal fun RcUnderlinedText(text: String, role: RcTextRole, modifier: Modifier = Modifier, color: Color = Color.Unspecified) {
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val ink = color.takeOrElse { LocalContentColor.current }
    RcText(
        text,
        role,
        modifier.drawWithContent {
            drawContent()
            val lines = layout ?: return@drawWithContent
            val thick = RcStroke.hairline.toPx()
            for (line in 0 until lines.lineCount) {
                val left = lines.getLineLeft(line)
                val top = lines.getLineBaseline(line) + UnderlineOffset.toPx()
                drawRect(ink, Offset(left, top), Size(lines.getLineRight(line) - left, thick), alpha = UNDERLINE_ALPHA)
            }
        },
        color = ink,
        onTextLayout = { layout = it },
    )
}

private val UnderlineOffset = 3.dp
private const val UNDERLINE_ALPHA = 0.25f

/** An underlined link inside a paragraph or a row, in the style of the text around it. */
@Composable
fun RcLink(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, role: RcTextRole = RcTextRole.Ui, color: Color = Color.Unspecified) {
    RcUnderlinedText(label, role, modifier.rcControl(remember { MutableInteractionSource() }, onClick), color)
}

enum class RcIconButtonVariant {
    /** Surface with a border. */
    Outline,

    /** No box: bars and sheets. */
    Ghost,

    /** Accent fill: the composer's send button. */
    Solid,
}

/**
 * @param label names the action, not the picture: "Close", never "X"
 * @param on what it opens is open, or the tool is active: accent fill
 * @param small 36 drawn instead of 48. The touch target stays 48
 */
@Composable
fun RcIconButton(
    icon: RcIcon,
    label: String,
    modifier: Modifier = Modifier,
    variant: RcIconButtonVariant = RcIconButtonVariant.Ghost,
    small: Boolean = false,
    iconSize: Dp = if (small) RcSize.iconControl else RcSize.iconControlBar,
    enabled: Boolean = true,
    on: Boolean = false,
    loading: Boolean = false,
    tint: Color = Color.Unspecified,
    onClick: () -> Unit,
) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val solid = on || variant == RcIconButtonVariant.Solid
    val target = when {
        solid && !enabled -> colors.accentDisabled
        solid -> if (pressed) colors.accentPressed else colors.accent
        pressed -> colors.fill
        variant == RcIconButtonVariant.Outline -> colors.surface
        else -> Color.Transparent
    }
    val fill by animateColorAsState(target, RcMotion.press.spec(RcTheme.reduceMotion), label = "fill")
    val content = when {
        solid -> colors.onAccent
        !enabled -> colors.textDisabled
        else -> tint.takeOrElse { if (variant == RcIconButtonVariant.Ghost) colors.textSoft else colors.text }
    }
    val outlined = variant == RcIconButtonVariant.Outline && !solid
    Box(
        modifier
            .size(if (small) RcSize.iconButtonGhost else RcSize.iconButton)
            .background(fill)
            .then(if (outlined) Modifier.border(RcStroke.hairline, colors.borderStrong) else Modifier)
            .rcControl(source, onClick = { if (!loading) onClick() }, enabled = enabled, role = Role.Button)
            .semantics {
                contentDescription = label
                if (loading) stateDescription = "Loading"
            },
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides content) {
            if (loading) RcSpinner() else RcIconImage(icon, size = iconSize)
        }
    }
}

/** Two buttons of the same width side by side, the main one last. With large text they stand below each other. */
@Composable
fun RcButtonPair(modifier: Modifier = Modifier, first: @Composable (Modifier) -> Unit, second: @Composable (Modifier) -> Unit) {
    RcButtonRow(modifier.fillMaxWidth()) {
        first(Modifier)
        second(Modifier)
    }
}

/**
 * Buttons side by side while every label fits on one line, else below each other over the whole width.
 *
 * @param equal true: all as wide as the row allows. False: each as wide as its label, at the end of the row
 */
@Composable
fun RcButtonRow(modifier: Modifier = Modifier, equal: Boolean = true, content: @Composable () -> Unit) {
    Layout(content, modifier) { buttons, constraints ->
        if (buttons.isEmpty()) return@Layout layout(constraints.minWidth, constraints.minHeight) {}
        val gap = RcSpacing.targetGap.roundToPx()
        val gaps = gap * (buttons.size - 1)
        val wanted = buttons.map { it.maxIntrinsicWidth(Constraints.Infinity) }
        val needed = (if (equal) wanted.max() * buttons.size else wanted.sum()) + gaps
        val room = if (constraints.hasBoundedWidth) constraints.maxWidth else needed
        val loose = Constraints(maxHeight = constraints.maxHeight)
        if (needed > room) {
            val rows = buttons.map { it.measure(loose.copy(minWidth = room, maxWidth = room)) }
            layout(room, constraints.constrainHeight(rows.sumOf { it.height } + gaps)) {
                var y = 0
                for (row in rows) {
                    row.place(0, y)
                    y += row.height + gap
                }
            }
        } else {
            val width = if (equal || constraints.hasFixedWidth) room else needed
            val each = (width - gaps) / buttons.size
            val row = buttons.mapIndexed { i, button ->
                val own = if (equal) each else wanted[i]
                button.measure(loose.copy(minWidth = own, maxWidth = own))
            }
            val height = constraints.constrainHeight(row.maxOf { it.height })
            layout(width, height) {
                var x = width - row.sumOf { it.width } - gaps
                for (button in row) {
                    button.place(x, (height - button.height) / 2)
                    x += button.width + gap
                }
            }
        }
    }
}
