package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Only the switch. [label] is for TalkBack: with a visible title use [RcSwitchRow]. */
@Composable
fun RcSwitch(checked: Boolean, onChange: (Boolean) -> Unit, label: String, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val source = remember { MutableInteractionSource() }
    Box(
        modifier
            .toggleable(checked, source, rcFocusRing(circle = false), enabled, Role.Switch, onChange)
            .semantics { contentDescription = label },
    ) { SwitchFace(checked, enabled) }
}

/** The drawing: 44 by 26. The thumb goes from 3 to 21, counted from inside the border as in CSS: 4 are free on all sides. */
@Composable
private fun SwitchFace(checked: Boolean, enabled: Boolean) {
    val colors = RcTheme.colors
    val reduce = RcTheme.reduceMotion
    val track by animateColorAsState(if (checked) colors.accent else colors.surface, RcMotion.press.spec(reduce), label = "track")
    val thumb by animateColorAsState(if (checked) colors.onAccent else colors.borderInput, RcMotion.press.spec(reduce), label = "thumb")
    val x by animateDpAsState(
        if (checked) RcSize.switchThumbOn else RcSize.switchThumbOff,
        RcMotion.switchThumb.spec(reduce),
        label = "x",
    )
    Box(
        Modifier
            .alpha(if (enabled) 1f else RcOpacity.disabledSwitch)
            .size(RcSize.switchWidth, RcSize.switchHeight)
            .background(track, CircleShape)
            .border(RcStroke.hairline, colors.switchOffBorder, CircleShape),
        contentAlignment = Alignment.CenterStart,
    ) {
        Spacer(Modifier.offset { IntOffset((x + RcStroke.hairline).roundToPx(), 0) }.size(RcSize.switchThumb).drawBehind { drawCircle(thumb) })
    }
}

/** Title, an optional note and a switch. The whole row is the target. */
@Composable
fun RcSwitchRow(
    title: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    enabled: Boolean = true,
    last: Boolean = false,
    sidePadding: Boolean = true,
) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSwitch)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .toggleable(checked, source, LocalIndication.current, enabled, Role.Switch, onChange)
            .padding(horizontal = if (sidePadding) RcSpacing.s16 else 0.dp, vertical = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(title, RcTextRole.Body, color = if (enabled) colors.text else colors.textDisabled)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
        SwitchFace(checked, enabled)
    }
}

/** A box with a check and its text. [state] Indeterminate: some of the items below it are on. */
@Composable
fun RcCheckbox(
    label: String,
    state: ToggleableState,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    enabled: Boolean = true,
) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.touchTarget)
            .triStateToggleable(state, source, LocalIndication.current, enabled, Role.Checkbox, onClick)
            .padding(vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val on = state != ToggleableState.Off
        val fill by animateColorAsState(
            when {
                on && !enabled -> colors.accentDisabled
                on -> colors.accent
                enabled -> colors.surface
                else -> colors.fill
            },
            RcMotion.press.spec(RcTheme.reduceMotion),
            label = "fill",
        )
        Box(
            Modifier
                .size(RcSize.checkbox)
                .background(fill)
                .then(if (on) Modifier else Modifier.border(RcStroke.hairline, colors.borderInput)),
            contentAlignment = Alignment.Center,
        ) {
            when (state) {
                ToggleableState.On -> RcIconImage(RcIcon.Selected, size = 14.dp, weight = RcIconWeight.Bold, tint = colors.onAccent)
                ToggleableState.Indeterminate -> Spacer(Modifier.size(10.dp, 2.dp).background(colors.onAccent))
                ToggleableState.Off -> Unit
            }
        }
        Column(Modifier.weight(1f)) {
            RcText(label, RcTextRole.Body, color = if (enabled) colors.text else colors.textDisabled)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
fun RcCheckbox(
    label: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    enabled: Boolean = true,
) = RcCheckbox(label, ToggleableState(checked), { onChange(!checked) }, modifier, note, enabled)

/** The cards of one question. Put [RcRadioCard]s into it. */
@Composable
fun RcRadioGroup(label: String, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().selectableGroup().semantics { contentDescription = label },
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        content = content,
    )
}

/** A choice with room for an explanation. [leading] stands between the ring and the text: a picture or a swatch. */
@Composable
fun RcRadioCard(
    title: String,
    selected: Boolean,
    onSelect: () -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    enabled: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = RcTheme.colors
    Row(
        modifier.radioBox(selected, enabled, onSelect)
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSwitch)
            .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioRing(selected, enabled)
        leading?.invoke()
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(title, RcTextRole.Body, color = if (enabled) colors.text else colors.textDisabled)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
        trailing?.invoke()
    }
}

/** A choice that shows what it looks like: a picture of the board theme with its name below. */
@Composable
fun RcSwatchCard(
    title: String,
    selected: Boolean,
    onSelect: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    preview: @Composable () -> Unit,
) {
    val colors = RcTheme.colors
    Column(
        modifier.radioBox(selected, enabled, onSelect).padding(RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        Box(Modifier.fillMaxWidth()) { preview() }
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RadioRing(selected, enabled)
            RcText(title, RcTextRole.Ui, Modifier.weight(1f), color = if (enabled) colors.text else colors.textDisabled)
        }
    }
}

@Composable
private fun Modifier.radioBox(selected: Boolean, enabled: Boolean, onSelect: () -> Unit): Modifier {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val fill by animateColorAsState(
        if (pressed && !selected) colors.fill else colors.surface,
        RcMotion.press.spec(RcTheme.reduceMotion),
        label = "fill",
    )
    return background(fill)
        .border(
            if (selected) RcStroke.hairline + RcStroke.selectedInset else RcStroke.hairline,
            if (selected) colors.accent else colors.borderStrong,
        )
        .selectable(selected, source, rcFocusRing(), enabled, Role.RadioButton, onSelect)
}

@Composable
private fun RadioRing(selected: Boolean, enabled: Boolean) {
    val colors = RcTheme.colors
    val color: Color = when {
        !enabled -> colors.textDisabled
        selected -> colors.accent
        else -> colors.borderInput
    }
    Spacer(
        Modifier.size(RcSize.checkbox).drawBehind {
            val line = RcStroke.radioRing.toPx()
            drawCircle(color, radius = (size.minDimension - line) / 2, style = Stroke(line))
            if (selected) drawCircle(color, radius = RcSize.radioDot.toPx() / 2)
        },
    )
}

/** Two flat squares of a board theme, twice as wide as high. For [RcSwatchCard]. */
@Composable
fun RcSquaresSwatch(light: Color, dark: Color, modifier: Modifier = Modifier) {
    val line = RcTheme.colors.borderSubtle
    Spacer(
        modifier.fillMaxWidth().aspectRatio(2f).drawBehind {
            drawRect(light, size = Size(size.width / 2, size.height))
            drawRect(dark, Offset(size.width / 2, 0f), Size(size.width / 2, size.height))
        }.border(RcStroke.hairline, line),
    )
}
