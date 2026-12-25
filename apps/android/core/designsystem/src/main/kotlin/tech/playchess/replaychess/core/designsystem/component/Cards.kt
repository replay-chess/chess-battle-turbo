package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * A surface with a line around it.
 *
 * @param padding [RcSpacing.cardPaddingCompact], [RcSpacing.cardPadding] or [RcSpacing.cardPaddingHero]; 0 for a card of rows
 * @param onClick the whole card is a button and turns grey while it is pressed
 */
@Composable
fun RcCard(
    modifier: Modifier = Modifier,
    padding: Dp = RcSpacing.cardPadding,
    gap: Dp = 0.dp,
    border: Color = RcTheme.colors.border,
    description: String? = null,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val fill by animateColorAsState(
        if (pressed) colors.fill else colors.surface,
        RcMotion.press.spec(RcTheme.reduceMotion),
        label = "fill",
    )
    Column(
        modifier
            .fillMaxWidth()
            .background(fill)
            .border(RcStroke.hairline, border)
            .then(if (onClick != null) Modifier.rcControl(source, onClick) else Modifier)
            .rcDescription(description)
            .padding(RcStroke.hairline)
            .padding((padding - RcStroke.hairline).coerceAtLeast(0.dp)),
        verticalArrangement = Arrangement.spacedBy(gap),
        content = content,
    )
}

/** First child of a card with no padding: a label in capitals, tools on the right, a line below. */
@Composable
fun RcCardHeader(title: String, modifier: Modifier = Modifier, line: Boolean = true, actions: @Composable RowScope.() -> Unit = {}) {
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.button)
            .then(if (line) Modifier.rcEdges(RcTheme.colors.border, bottom = true) else Modifier)
            .padding(horizontal = RcSpacing.cardPadding, vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcOverline(title, Modifier.weight(1f))
        actions()
    }
}

/** A section label in capitals. It is a heading for TalkBack. */
@Composable
fun RcOverline(text: String, modifier: Modifier = Modifier, color: Color = RcTheme.colors.textSoft, heading: Boolean = true) {
    RcText(text, RcTextRole.Overline, if (heading) modifier.semantics { heading() } else modifier, color = color)
}

/**
 * A row that opens something: icon or picture, title, a line of explanation, an arrow.
 *
 * @param leading instead of [icon]: a mini board, a picture, an avatar
 * @param trailing before the arrow: a tag or a value
 * @param last without the line below
 */
@Composable
fun RcHubRow(
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    icon: RcIcon? = null,
    enabled: Boolean = true,
    last: Boolean = false,
    arrow: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowHub)
            .then(if (last) Modifier else Modifier.rcEdges(colors.border, bottom = true))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val ink = if (enabled) colors.text else colors.textDisabled
        when {
            leading != null -> leading()
            icon != null -> RcIconImage(icon, size = RcSize.iconTab, weight = RcIconWeight.Row, tint = ink)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(title, RcTextRole.Button, color = ink)
            if (subtitle != null) RcText(subtitle, RcTextRole.Ui, color = if (enabled) colors.textSoft else colors.textDisabled)
        }
        trailing?.invoke(this)
        if (arrow) RcIconImage(RcIcon.Forward, tint = if (enabled) colors.textSoft else colors.textDisabled)
    }
}

/**
 * A row of Settings: icon, title, the current value and a chevron.
 *
 * @param chevron the row opens a page. False for an action that happens in place, as Sign Out
 * @param destructive title and icon in red
 */
@Composable
fun RcSettingsRow(
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: RcIcon? = null,
    value: String? = null,
    note: String? = null,
    chevron: Boolean = true,
    destructive: Boolean = false,
    enabled: Boolean = true,
    last: Boolean = false,
) {
    val colors = RcTheme.colors
    val ink = when {
        !enabled -> colors.textDisabled
        destructive -> colors.bad
        else -> colors.text
    }
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSettings)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) RcIconImage(icon, size = RcSize.iconTab, weight = RcIconWeight.Row, tint = ink)
        Column(Modifier.weight(1f)) {
            RcText(title, RcTextRole.Body, color = ink)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
        if (value != null) {
            RcText(
                value,
                RcTextRole.Ui,
                Modifier.atMost(VALUE_SHARE),
                color = if (enabled) colors.textSoft else colors.textDisabled,
                textAlign = TextAlign.End,
            )
        }
        if (chevron) RcIconImage(RcIcon.RowChevron, size = 14.dp, tint = colors.textMuted)
    }
}

/** The widest a value gets beside its label. */
private const val VALUE_SHARE = 0.6f

/** Label on the left, value on the right: the lines of a plan or of the details of a game. */
@Composable
fun RcValueRow(label: String, value: String, modifier: Modifier = Modifier, last: Boolean = false, valueColor: Color = RcTheme.colors.text) {
    Row(
        modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .then(if (last) Modifier else Modifier.rcEdges(RcTheme.colors.borderSubtle, bottom = true))
            .padding(vertical = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(label, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = RcTheme.colors.textSoft)
        RcText(value, RcTextRole.Button, Modifier.atMost(VALUE_SHARE), color = valueColor, textAlign = TextAlign.End)
    }
}

/** The head of a screen: a label, one title in the serif, an info button beside it, buttons on the right. */
@Composable
fun RcPageHeader(
    title: String,
    modifier: Modifier = Modifier,
    overline: String? = null,
    subtitle: String? = null,
    padding: PaddingValues = PaddingValues(RcSpacing.screenMargin),
    info: (@Composable () -> Unit)? = null,
    actions: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = RcTheme.colors
    Row(
        modifier.fillMaxWidth().padding(padding),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        verticalAlignment = Alignment.Bottom,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            if (overline != null) RcOverline(overline, heading = false)
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4), verticalAlignment = Alignment.CenterVertically) {
                RcText(title, RcTextRole.Title, Modifier.weight(1f, fill = false).semantics { heading() }, color = colors.text)
                info?.invoke()
            }
            if (subtitle != null) RcText(subtitle, RcTextRole.Body, color = colors.textSoft)
        }
        if (actions != null) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                verticalAlignment = Alignment.CenterVertically,
                content = actions,
            )
        }
    }
}

/** A row that opens and closes the text below it. */
@Composable
fun RcDisclosure(
    title: String,
    expanded: Boolean,
    onChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    val turn by animateFloatAsState(if (expanded) 180f else 0f, RcMotion.disclosure.spec(RcTheme.reduceMotion), label = "chevron")
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = RcSize.touchTarget)
                .clickable(role = Role.Button, onClickLabel = if (expanded) "Close" else "Open") { onChange(!expanded) }
                .semantics { stateDescription = if (expanded) "Open" else "Closed" }
                .padding(vertical = RcSpacing.s4),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcText(title, RcTextRole.Button, Modifier.weight(1f), color = colors.text)
            RcIconImage(RcIcon.Disclosure, Modifier.rotate(turn), tint = colors.textSoft)
        }
        if (expanded) content()
    }
}

/** A big figure with its name below: "78 Accuracy". */
@Composable
fun RcStatTile(
    value: String,
    label: String,
    modifier: Modifier = Modifier,
    unit: String? = null,
    valueColor: Color = RcTheme.colors.text,
    description: String? = null,
) {
    val colors = RcTheme.colors
    Column(
        modifier
            .background(colors.surface)
            .border(RcStroke.hairline, colors.border)
            .semantics(mergeDescendants = true) { contentDescription = description ?: "$label: $value${unit.orEmpty()}" }
            .padding(horizontal = 13.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(value, RcTextRole.StatNumber, Modifier.alignByBaseline(), color = valueColor, maxLines = 1)
            if (unit != null) RcText(unit, RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft, maxLines = 1)
        }
        RcText(label, RcTextRole.Tag, color = colors.textSoft, maxLines = 2)
    }
}

/** Tiles of the same size next to each other, 8 apart. */
@Composable
fun RcStatGrid(modifier: Modifier = Modifier, tiles: List<Pair<String, String>>) {
    Row(modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        tiles.forEach { (value, label) -> RcStatTile(value, label, Modifier.weight(1f).fillMaxHeight()) }
    }
}

/** Text over the whole width with a readable line length on a tablet. */
@Composable
internal fun RcReadable(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = RcSize.readableMaxWidth).fillMaxWidth(), content = content)
    }
}
