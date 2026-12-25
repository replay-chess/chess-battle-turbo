package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcBrand
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RC_TALL_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The bar at the top, 48 high and without a line. A tab root has the logo and the name (`RcBrandLockup`) in [leading], a detail screen [RcBackButton]
 * and a centred [title]. When the title does not fit between the sides it is cut, never moved over them.
 */
@Composable
fun RcTopBar(
    modifier: Modifier = Modifier,
    title: String? = null,
    background: Color = RcTheme.colors.bg,
    leading: @Composable () -> Unit = {},
    trailing: @Composable RowScope.() -> Unit = {},
) {
    val color = RcTheme.colors.text
    Layout(
        modifier = modifier.fillMaxWidth().background(background).heightIn(min = RcSize.topBar),
        content = {
            Box { leading() }
            Row(verticalAlignment = Alignment.CenterVertically, content = trailing)
            Box {
                if (title != null) {
                    RcText(
                        title,
                        RcTextRole.NavTitle,
                        Modifier.semantics { heading() },
                        color = color,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                    )
                }
            }
        },
    ) { (start, end, middle), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val right = end.measure(loose)
        val left = start.measure(loose.copy(maxWidth = (loose.maxWidth - right.width).coerceAtLeast(0)))
        val gap = RcSpacing.s8.roundToPx()
        val free = (constraints.maxWidth - left.width - right.width - 2 * gap).coerceAtLeast(0)
        val text = middle.measure(loose.copy(maxWidth = free))
        val height = maxOf(constraints.minHeight, left.height, right.height, text.height)
        layout(constraints.maxWidth, height) {
            left.place(0, (height - left.height) / 2)
            right.place(constraints.maxWidth - right.width, (height - right.height) / 2)
            val centred = (constraints.maxWidth - text.width) / 2
            val x = centred.coerceIn(left.width + gap, (constraints.maxWidth - right.width - gap - text.width).coerceAtLeast(left.width + gap))
            text.place(x, (height - text.height) / 2)
        }
    }
}

/** A chevron and the name of the screen it goes back to. TalkBack says "Back to Train". */
@Composable
fun RcBackButton(parent: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Row(
        modifier
            .heightIn(min = RcSize.touchTarget)
            .clickable(role = Role.Button, onClick = onClick)
            .clearAndSetSemantics { contentDescription = if (parent == null) "Back" else "Back to $parent" }
            .padding(start = RcSpacing.s16, end = RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The chevron has empty space at its left in the picture: it is moved so that its tip stands on the margin.
        RcIconImage(RcIcon.Back, Modifier.offset(x = (-6).dp), size = RcSize.iconTab, tint = colors.text)
        if (parent != null) {
            RcChromeFontScale {
                RcText(parent, RcTextRole.ButtonSecondary, Modifier.offset(x = (-6).dp).widthIn(max = 112.dp), color = colors.text, maxLines = 1)
            }
        }
    }
}

/** The picture of the signed-in person in a bar. It opens the Account sheet. */
@Composable
fun RcAccountButton(name: String, onClick: () -> Unit, modifier: Modifier = Modifier, picture: Painter? = null) {
    Box(
        modifier
            .size(RcSize.touchTarget)
            .rcControl(remember { MutableInteractionSource() }, onClick)
            .semantics { contentDescription = "Account" },
        contentAlignment = Alignment.Center,
    ) { RcAvatarView(name, style = RcAvatarStyle.Neutral, picture = picture) }
}

/** One tab of the app. [dot]: something new is waiting there, and [dotLabel] says what. */
class RcTabItem<T>(val value: T, val label: String, val icon: RcIcon, val dot: Boolean = false, val dotLabel: String = "new")

/** The bar at the bottom: 56 and the inset of the system below it. It is opaque and has no pill. */
@Composable
fun <T> RcTabBar(items: List<RcTabItem<T>>, selected: T?, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .navigationBarsPadding()
            .height(RcSize.tabBar)
            .selectableGroup(),
    ) {
        items.forEach { item ->
            val current = item.value == selected
            val ink = if (current) colors.text else colors.textSoft
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .selectable(selected = current, role = Role.Tab, onClick = { onSelect(item.value) })
                    .clearAndSetSemantics { contentDescription = if (item.dot) "${item.label}, ${item.dotLabel}" else item.label },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(RcSize.tabBarGap, Alignment.CenterVertically),
            ) {
                Box {
                    RcIconImage(item.icon, size = RcSize.iconTab, weight = RcIconWeight.Row, tint = ink)
                    if (item.dot) {
                        Spacer(
                            Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = 5.dp, y = (-1).dp)
                                .size(RcSize.tabDot)
                                .background(colors.accent, CircleShape),
                        )
                    }
                }
                RcText(item.label, if (current) RcTextRole.TabLabelCurrent else RcTextRole.TabLabel, color = ink, maxLines = 1)
            }
        }
    }
}

/**
 * The bar at the side of a wide window, in the place of [RcTabBar]: the logo, the tabs as pictures, and [footer] at the
 * bottom. It keeps clear of the system bars and of a camera at its side, and is opaque below them.
 *
 * @param footer gets false when the window is too low for more than one button
 */
@Composable
fun <T> RcNavRail(
    items: List<RcTabItem<T>>,
    selected: T?,
    onLogo: () -> Unit,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    footer: @Composable ColumnScope.(hasRoom: Boolean) -> Unit = {},
) {
    val colors = RcTheme.colors
    BoxWithConstraints(
        modifier
            .fillMaxHeight()
            .background(colors.bg)
            .rcEdges(colors.border, right = true)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical + WindowInsetsSides.Start))
            .width(RailWidth),
    ) {
        val hasRoom = maxHeight >= RailRoom
        Column(
            Modifier.fillMaxHeight().padding(bottom = if (hasRoom) RcSpacing.s12 else RcSpacing.s4),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                Modifier
                    .padding(vertical = if (hasRoom) RcSpacing.s12 else 0.dp)
                    .size(RcSize.touchTarget)
                    .clickable(role = Role.Button, onClick = onLogo)
                    .semantics { contentDescription = "ReplayChess home" },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(RcBrand.Small.res(colors.isDark)), null, Modifier.size(RcSize.brandRail), colors.text)
            }
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).selectableGroup(),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s2),
            ) {
                items.forEach { item -> RailItem(item, item.value == selected) { onSelect(item.value) } }
            }
            RcDivider(Modifier.width(RcSize.touchTarget))
            Column(
                Modifier.padding(top = if (hasRoom) RcSpacing.s8 else 0.dp),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            ) { footer(hasRoom) }
        }
    }
}

@Composable
private fun RailItem(item: RcTabItem<*>, current: Boolean, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val ink = if (current) colors.onAccent else colors.textSoft
    Box(
        Modifier
            .size(RcSize.touchTarget)
            .background(if (current) colors.accent else Color.Transparent)
            .selectable(selected = current, role = Role.Tab, onClick = onClick)
            .semantics { contentDescription = if (item.dot) "${item.label}, ${item.dotLabel}" else item.label },
        contentAlignment = Alignment.Center,
    ) {
        Box {
            RcIconImage(item.icon, size = RcSize.iconControlBar, weight = RcIconWeight.Row, tint = ink)
            if (item.dot) {
                Spacer(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 5.dp, y = (-2).dp)
                        .size(RcSize.tabDot)
                        .background(if (current) colors.onAccent else colors.accent, CircleShape),
                )
            }
        }
    }
}

/** Without the insets of the system beside it. */
private val RailWidth = 64.dp

/** Lower than this, the rail draws itself closer and [RcNavRail]'s footer has one button. */
private val RailRoom = 480.dp

/** The main button of a screen, pinned to the bottom with a line above it. [maxWidth]: as wide as what stands above it. */
@Composable
fun RcBottomActions(
    modifier: Modifier = Modifier,
    insets: Boolean = true,
    maxWidth: Dp = RcSize.maxBoardReview,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    Box(
        modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .then(if (insets) Modifier.navigationBarsPadding().imePadding() else Modifier),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier
                .widthIn(max = maxWidth)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            horizontalAlignment = Alignment.CenterHorizontally,
            content = content,
        )
    }
}

/**
 * An answer the player must give, above the control bar: "knightowl_88 offers a draw", Decline and Accept.
 *
 * @param text follows the name
 * @param until when the offer ends, on the clock of `SystemClock.elapsedRealtime()`, after [totalMillis]
 * @param decline null: only one button
 * @param accept null: the player's own offer, with Cancel only (give it as [decline])
 * @param busy the answer is on its way
 */
@Composable
fun RcOfferBar(
    name: String,
    text: String,
    onDecline: () -> Unit,
    onAccept: () -> Unit,
    modifier: Modifier = Modifier,
    decline: String? = "Decline",
    accept: String? = "Accept",
    until: Long? = null,
    totalMillis: Long = 30_000,
    busy: Boolean = false,
) {
    val colors = RcTheme.colors
    // Words beside a ring and two buttons have no room left at a large text size.
    val isTall = LocalDensity.current.fontScale >= RC_TALL_FONT_SCALE
    val words: @Composable (Modifier) -> Unit = { place ->
        RcText(
            buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(name) }
                append(" $text")
            },
            RcTextRole.Ui,
            place.semantics { liveRegion = if (accept == null) LiveRegionMode.Polite else LiveRegionMode.Assertive },
            color = colors.text,
        )
    }
    val ring: @Composable () -> Unit = {
        if (until != null) RcCountdown(until, totalMillis, size = RcSize.ringChip, digits = RcTextRole.Rating, gap = RcSpacing.s6)
    }
    val answers: @Composable (Modifier) -> Unit = { place ->
        if (decline != null) RcButton(decline, onDecline, place, variant = RcButtonVariant.Secondary, enabled = !busy)
        if (accept != null) RcButton(accept, onAccept, place, loading = busy)
    }
    val bar = modifier
        .fillMaxWidth()
        .background(colors.fill)
        .rcEdges(colors.border, top = true)
        .padding(start = RcSpacing.s12, end = RcSpacing.sheetGap, top = RcSpacing.s8, bottom = RcSpacing.s8)
    val gaps = Arrangement.spacedBy(RcSpacing.s8)
    if (isTall) {
        Column(bar, verticalArrangement = gaps) {
            Row(horizontalArrangement = gaps, verticalAlignment = Alignment.CenterVertically) {
                words(Modifier.weight(1f))
                ring()
            }
            Row(horizontalArrangement = gaps) { answers(Modifier.weight(1f)) }
        }
    } else {
        Row(bar, horizontalArrangement = gaps, verticalAlignment = Alignment.CenterVertically) {
            words(Modifier.weight(1f))
            ring()
            answers(Modifier)
        }
    }
}
