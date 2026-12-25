package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.Image
import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.FocusInteraction
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.layout.layout
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcShadow
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.util.Locale

/**
 * Text in one of the styles of the design system. It does what the style alone cannot: capitals for overlines and tags
 * (TalkBack and tests still get [text] as it was written), and the 1.3 limit of the font scale for bars, clocks and tags.
 *
 * @param color unspecified: the colour of the control or surface around it
 */
@Composable
fun RcText(
    text: String,
    role: RcTextRole,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    textAlign: TextAlign = TextAlign.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    softWrap: Boolean = true,
    onTextLayout: ((TextLayoutResult) -> Unit)? = null,
) {
    if (role.uppercase) {
        RcText(
            AnnotatedString(text.uppercase(Locale.ROOT)),
            role,
            modifier.clearAndSetSemantics { this.text = AnnotatedString(text) },
            color,
            textAlign,
            maxLines,
            softWrap,
            onTextLayout,
        )
    } else {
        RcText(AnnotatedString(text), role, modifier, color, textAlign, maxLines, softWrap, onTextLayout)
    }
}

/** The same for text with bold or coloured parts. It is drawn as it is: it does not turn into capitals. */
@Composable
fun RcText(
    text: AnnotatedString,
    role: RcTextRole,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    textAlign: TextAlign = TextAlign.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    softWrap: Boolean = true,
    onTextLayout: ((TextLayoutResult) -> Unit)? = null,
) {
    val style = RcTheme.type.style(role).merge(
        color = color.takeOrElse { LocalContentColor.current },
        textAlign = textAlign,
        lineBreak = if (role.isSerif) LineBreak.Heading else LineBreak.Unspecified,
    )
    val content = @Composable {
        BasicText(
            text = text,
            modifier = modifier,
            style = style,
            onTextLayout = onTextLayout,
            overflow = if (maxLines == Int.MAX_VALUE && softWrap) TextOverflow.Clip else TextOverflow.Ellipsis,
            softWrap = softWrap,
            maxLines = maxLines,
        )
    }
    if (role.capped) RcChromeFontScale(content) else content()
}

private val RcTextRole.isSerif: Boolean
    get() = when (this) {
        RcTextRole.Title, RcTextRole.Heading, RcTextRole.OnboardingTitle, RcTextRole.EmptyPage, RcTextRole.Result,
        RcTextRole.ResultLarge, RcTextRole.ResultCompact, RcTextRole.SectionSerif, RcTextRole.CardSerif, RcTextRole.PaywallHead,
        -> true
        else -> false
    }

/** One of the icons, tinted. Without [description] it is decoration: the text next to it says the same. */
@Composable
fun RcIconImage(
    icon: RcIcon,
    modifier: Modifier = Modifier,
    size: Dp = RcSize.iconControl,
    weight: RcIconWeight? = null,
    tint: Color = Color.Unspecified,
    description: String? = null,
) {
    Image(
        painter = painterResource(icon.res(weight)),
        contentDescription = description,
        modifier = modifier.size(size),
        colorFilter = ColorFilter.tint(tint.takeOrElse { LocalContentColor.current }),
    )
}

/** An icon beside a text of several lines: it stands in the middle of the first one, at every text size. */
@Composable
internal fun RcLeadingIcon(icon: RcIcon, beside: RcTextRole, tint: Color, size: Dp = RcSize.iconControl) {
    val style = RcTheme.type.style(beside)
    // The line heights of the styles count in the size of the letters.
    val line = with(LocalDensity.current) { style.fontSize.toDp() } * style.lineHeight.value
    Box(Modifier.height(line.coerceAtLeast(size)), contentAlignment = Alignment.Center) { RcIconImage(icon, size = size, tint = tint) }
}

/** A full-width line, 1 high. */
@Composable
fun RcDivider(modifier: Modifier = Modifier, color: Color = RcTheme.colors.border) {
    Box(modifier.fillMaxWidth().height(RcStroke.hairline).background(color))
}

@Composable
internal fun RcVerticalDivider(modifier: Modifier = Modifier, color: Color = RcTheme.colors.border) {
    Box(modifier.fillMaxHeight().width(RcStroke.hairline).background(color))
}

/** A line on some of the edges, drawn inside the bounds and over the background. */
fun Modifier.rcEdges(
    color: Color,
    top: Boolean = false,
    bottom: Boolean = false,
    left: Boolean = false,
    right: Boolean = false,
    width: Dp = RcStroke.hairline,
): Modifier = drawWithContent {
    drawContent()
    val line = width.roundToPx().toFloat()
    if (top) drawRect(color, size = Size(size.width, line))
    if (bottom) drawRect(color, Offset(0f, size.height - line), Size(size.width, line))
    if (left) drawRect(color, size = Size(line, size.height))
    if (right) drawRect(color, Offset(size.width - line, 0f), Size(line, size.height))
}

/** Not wider than this [share] of the room it gets. In a row the text beside it takes the rest. */
internal fun Modifier.atMost(share: Float): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(
        if (constraints.hasBoundedWidth) constraints.copy(minWidth = 0, maxWidth = (constraints.maxWidth * share).toInt()) else constraints,
    )
    layout(placeable.width, placeable.height) { placeable.place(0, 0) }
}

/** Not higher than the window, so that what scrolls inside it has an end. */
@Composable
internal fun Modifier.withinWindow(share: Float = 1f): Modifier =
    heightIn(max = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() } * share)

/** A drop shadow with the blur of the token, the same on every Android version. Put it before the background. */
@Composable
fun Modifier.rcShadow(shadow: RcShadow, shape: Shape = RectangleShape): Modifier {
    val density = LocalDensity.current
    // Skia turns the radius of a blur filter into a standard deviation of radius * 0.57735 + 0.5.
    val radius = with(density) { ((shadow.sigma.toPx() - 0.5f) / 0.57735f).coerceAtLeast(0f).toDp() }
    return dropShadow(shape, Shadow(radius = radius, color = shadow.color(RcTheme.colors.isDark), offset = DpOffset(0.dp, shadow.y)))
}

/**
 * A click for a control that draws its own pressed state: only the focus ring for a keyboard or a switch is added. The
 * system widens the touch target of a smaller control to 48.
 */
@Composable
internal fun Modifier.rcControl(
    source: MutableInteractionSource,
    onClick: () -> Unit,
    enabled: Boolean = true,
    role: Role = Role.Button,
    label: String? = null,
): Modifier = clickable(
    interactionSource = source,
    indication = rcFocusRing(),
    enabled = enabled,
    onClickLabel = label,
    role = role,
    onClick = onClick,
)

@Composable
internal fun rcFocusRing(circle: Boolean = false): RcFocusRing = RcFocusRing(RcTheme.colors.focusRing, circle)

/** The focus ring: 2 wide, 2 away from the control. */
internal data class RcFocusRing(private val color: Color, private val circle: Boolean) : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = FocusRingNode(interactionSource, color, circle)
}

private class FocusRingNode(private val source: InteractionSource, private val color: Color, private val circle: Boolean) :
    Modifier.Node(), DrawModifierNode {
    private var focused by mutableStateOf(false)

    override fun onAttach() {
        focused = false
        coroutineScope.launch {
            source.interactions.collect { interaction ->
                when (interaction) {
                    is FocusInteraction.Focus -> focused = true
                    is FocusInteraction.Unfocus -> focused = false
                }
            }
        }
    }

    override fun ContentDrawScope.draw() {
        drawContent()
        if (!focused) return
        val line = RcStroke.focus.toPx()
        val out = line * 1.5f
        val area = Size(size.width + 2 * out, size.height + 2 * out)
        if (circle) {
            drawCircle(color, radius = area.minDimension / 2, style = Stroke(line))
        } else {
            drawRect(color, Offset(-out, -out), area, style = Stroke(line))
        }
    }
}

/** One of several choices. [detail] is shown smaller behind the label, [description] is what TalkBack says instead of it. */
data class RcOption<T>(
    val value: T,
    val label: String,
    val detail: String? = null,
    val icon: RcIcon? = null,
    val description: String? = null,
    val enabled: Boolean = true,
)

internal fun Modifier.rcDescription(description: String?): Modifier =
    if (description == null) this else semantics { contentDescription = description }
