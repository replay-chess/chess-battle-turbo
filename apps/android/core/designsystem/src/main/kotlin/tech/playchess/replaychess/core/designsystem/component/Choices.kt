package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.haptic.rcHaptics
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** One chip, on or off. */
@Composable
fun RcChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: RcIcon? = null,
    enabled: Boolean = true,
    description: String? = null,
) {
    val source = remember { MutableInteractionSource() }
    ChipBox(
        modifier,
        Modifier.toggleable(
            value = selected,
            interactionSource = source,
            indication = rcFocusRing(),
            enabled = enabled,
            role = Role.Checkbox,
            onValueChange = { onClick() },
        ).rcDescription(description),
        source, label, null, selected, enabled, icon, mono = false,
    )
}

/** A filter that is on. A tap takes it away. */
@Composable
fun RcRemovableChip(label: String, onRemove: () -> Unit, modifier: Modifier = Modifier) {
    val source = remember { MutableInteractionSource() }
    ChipBox(
        modifier,
        Modifier.rcControl(source, onRemove).clearAndSetSemantics { contentDescription = "Remove filter: $label" },
        source, label, null, on = true, enabled = true, icon = null, mono = false, trailing = RcIcon.Close,
    )
}

/** One choice out of several, on as many lines as needed. A tap on the chosen chip does nothing. */
@Composable
fun <T> RcChipGroup(
    options: List<RcOption<T>>,
    selected: T?,
    onSelect: (T) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
) {
    val haptics = rcHaptics()
    FlowRow(
        modifier.selectableGroup().semantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        options.forEach { option ->
            Choice(option, option.value == selected, mono = false, Modifier) {
                haptics.perform(RcHaptic.ValueStep)
                onSelect(option.value)
            }
        }
    }
}

/** Chips of the same width in [columns], in the figures font: time controls and strengths. */
@Composable
fun <T> RcChipGrid(
    options: List<RcOption<T>>,
    selected: T?,
    onSelect: (T) -> Unit,
    label: String,
    columns: Int,
    modifier: Modifier = Modifier,
) {
    val haptics = rcHaptics()
    Column(
        modifier.fillMaxWidth().selectableGroup().semantics { contentDescription = label },
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    ) {
        options.chunked(columns).forEach { line ->
            Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                line.forEach { option ->
                    Choice(option, option.value == selected, mono = true, Modifier.weight(1f).fillMaxHeight()) {
                        haptics.perform(RcHaptic.ValueStep)
                        onSelect(option.value)
                    }
                }
                repeat(columns - line.size) { Box(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun <T> Choice(option: RcOption<T>, selected: Boolean, mono: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    ChipBox(
        modifier,
        Modifier.selectable(
            selected = selected,
            interactionSource = source,
            indication = rcFocusRing(),
            enabled = option.enabled,
            role = Role.RadioButton,
            onClick = { if (!selected) onClick() },
        ).rcDescription(option.description),
        source, option.label, option.detail, selected, option.enabled, option.icon, mono,
    )
}

@Composable
private fun ChipBox(
    modifier: Modifier,
    control: Modifier,
    source: MutableInteractionSource,
    label: String,
    detail: String?,
    on: Boolean,
    enabled: Boolean,
    icon: RcIcon?,
    mono: Boolean,
    trailing: RcIcon? = null,
) {
    val colors = RcTheme.colors
    val pressed by source.collectIsPressedAsState()
    val fill by animateColorAsState(
        when {
            on && !enabled -> colors.accentDisabled
            on -> if (pressed) colors.accentPressed else colors.accent
            pressed -> colors.fill
            else -> colors.surface
        },
        RcMotion.press.spec(RcTheme.reduceMotion),
        label = "fill",
    )
    val content = when {
        on -> colors.onAccent
        !enabled -> colors.textDisabled
        else -> colors.text
    }
    Row(
        modifier
            .heightIn(min = RcSize.chip)
            .background(fill)
            .border(RcStroke.hairline, if (on) Color.Transparent else colors.borderStrong)
            .then(control)
            .padding(horizontal = if (mono) RcSpacing.s4 else RcSpacing.buttonPaddingSecondary, vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.iconLabelGap, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) RcIconImage(icon, tint = content)
        val role = if (mono) RcTextRole.MoveReview else RcTextRole.ButtonSecondary
        RcText(label, role, Modifier.weight(1f, fill = false), color = content, textAlign = TextAlign.Center)
        if (detail != null) RcText(detail, RcTextRole.Axis, color = if (on) content else colors.textSoft)
        if (trailing != null) RcIconImage(trailing, size = 14.dp, tint = content)
    }
}

/**
 * Segments with one of them chosen.
 *
 * @param fill the segments share the width equally; else each is as wide as its text
 * @param minWidth of one segment
 */
@Composable
fun <T> RcSegmented(
    options: List<RcOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    fill: Boolean = true,
    minWidth: Dp = 0.dp,
) {
    val colors = RcTheme.colors
    val haptics = rcHaptics()
    // The words stand side by side and must not break: they follow the text size as far as the bars do.
    RcChromeFontScale {
        Row(
            modifier
                .height(IntrinsicSize.Min)
                .heightIn(min = RcSize.chip)
                .background(colors.surface)
                .border(RcStroke.hairline, colors.borderStrong)
                .padding(RcStroke.hairline)
                .selectableGroup()
                .semantics { contentDescription = label },
        ) {
            options.forEachIndexed { index, option ->
                if (index > 0) RcVerticalDivider(color = colors.borderStrong)
                Segment(
                    option,
                    on = option.value == selected,
                    modifier = (if (fill) Modifier.weight(1f) else Modifier).fillMaxHeight().widthIn(min = minWidth),
                    sidePadding = if (fill) RcSpacing.s6 else RcSpacing.buttonPaddingSecondary,
                ) {
                    haptics.perform(RcHaptic.ValueStep)
                    onSelect(option.value)
                }
            }
        }
    }
}

@Composable
private fun <T> Segment(option: RcOption<T>, on: Boolean, modifier: Modifier, sidePadding: Dp, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val fill by animateColorAsState(
        when {
            on -> colors.accent
            pressed -> colors.fill
            else -> colors.surface
        },
        RcMotion.press.spec(RcTheme.reduceMotion),
        label = "fill",
    )
    val content = when {
        on -> colors.onAccent
        !option.enabled -> colors.textDisabled
        else -> colors.textSoft
    }
    Row(
        modifier
            .background(fill)
            .selectable(
                selected = on,
                interactionSource = source,
                indication = rcFocusRing(),
                enabled = option.enabled,
                role = Role.RadioButton,
                onClick = { if (!on) onClick() },
            )
            .rcDescription(option.description)
            .padding(horizontal = sidePadding, vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (option.icon != null) RcIconImage(option.icon, tint = content)
        RcText(option.label, RcTextRole.Ui, Modifier.weight(1f, fill = false), color = content, textAlign = TextAlign.Center)
        if (option.detail != null) RcText(option.detail, RcTextRole.Axis, color = content, maxLines = 1)
    }
}

enum class RcTabStyle {
    /** 13, sentence case, a line under the chosen tab. */
    Underline,

    /** 11, capitals in the figures font. */
    Overline,
}

/** Tabs inside a screen. More tabs than fit scroll sideways, and the chosen one is brought into view. */
@Composable
fun <T> RcTabs(
    tabs: List<RcOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    style: RcTabStyle = RcTabStyle.Underline,
    gap: Dp = RcSpacing.s24,
    sidePadding: Dp = RcSpacing.screenMargin,
    line: Boolean = true,
) {
    val colors = RcTheme.colors
    // Only the row moves. A request to bring a tab into view would also scroll the page around it.
    val scroll = rememberScrollState()
    var chosen by remember { mutableStateOf<IntRange?>(null) }
    val margin = with(LocalDensity.current) { sidePadding.roundToPx() }
    LaunchedEffect(chosen, scroll.viewportSize, scroll.maxValue, margin) {
        val place = chosen ?: return@LaunchedEffect
        val end = place.last + margin * 2 - scroll.viewportSize
        if (place.first < scroll.value) scroll.animateScrollTo(place.first) else if (end > scroll.value) scroll.animateScrollTo(end)
    }
    Row(
        modifier
            .fillMaxWidth()
            .then(if (line) Modifier.rcEdges(colors.border, bottom = true) else Modifier)
            .horizontalScroll(scroll)
            .selectableGroup()
            .padding(horizontal = sidePadding),
        horizontalArrangement = Arrangement.spacedBy(gap),
    ) {
        tabs.forEach { tab ->
            val on = tab.value == selected
            val source = remember { MutableInteractionSource() }
            Row(
                Modifier
                    .then(
                        if (on) {
                            Modifier.onPlaced { it.positionInParent().x.toInt().let { x -> chosen = x..x + it.size.width } }
                        } else {
                            Modifier
                        },
                    )
                    .heightIn(min = RcSize.subNav)
                    .then(if (on) Modifier.rcEdges(colors.accent, bottom = true, width = RcStroke.rule) else Modifier)
                    .selectable(
                        selected = on,
                        interactionSource = source,
                        indication = rcFocusRing(),
                        enabled = tab.enabled,
                        role = Role.Tab,
                        onClick = { onSelect(tab.value) },
                    )
                    .rcDescription(tab.description),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val content = when {
                    on -> colors.text
                    !tab.enabled -> colors.textDisabled
                    else -> colors.textSoft
                }
                if (style == RcTabStyle.Overline) {
                    RcText(tab.label, RcTextRole.Overline, color = content, maxLines = 1)
                } else {
                    // The bold text keeps its place, so that nothing moves when the choice changes.
                    Box(contentAlignment = Alignment.Center) {
                        RcText(tab.label, RcTextRole.UiStrong, Modifier.clearAndSetSemantics { }, color = Color.Transparent, maxLines = 1)
                        RcText(tab.label, if (on) RcTextRole.UiStrong else RcTextRole.Ui, color = content, maxLines = 1)
                    }
                }
                if (tab.detail != null) RcText(tab.detail, RcTextRole.Axis, color = content, maxLines = 1)
            }
        }
    }
}

/** The places of a tab root: "Today, Mistake Bank, Puzzles, Weakness Profile". */
@Composable
fun <T> RcSubNav(items: List<RcOption<T>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    RcTabs(items, selected, onSelect, modifier)
}
