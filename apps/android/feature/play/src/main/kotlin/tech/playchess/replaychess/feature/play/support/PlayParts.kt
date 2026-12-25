package tech.playchess.replaychess.feature.play.support

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChipGroup
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** From here on words that stand beside each other stand below each other. */
@Composable
internal fun isLargeText(): Boolean = LocalDensity.current.fontScale >= LARGE_TEXT

private const val LARGE_TEXT = 1.5f

/** Null until the picture is there, and when there is none: the initials stand in its place. */
@Composable
internal fun rememberPicture(url: String?): Painter? {
    if (url == null) return null
    val painter = rememberAsyncImagePainter(url)
    val state by produceState<AsyncImagePainter.State>(AsyncImagePainter.State.Empty, painter) { painter.state.collect { value = it } }
    return painter.takeIf { state is AsyncImagePainter.State.Success }
}

/** A choice with its heading. */
@Composable
internal fun LabelledChoice(label: String, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s6)) {
        RcOverline(label)
        content()
    }
}

/** A segmented control; with very large text chips in rows, because four words do not fit beside each other then. */
@Composable
internal fun <T> ChoiceBar(options: List<RcOption<T>>, selected: T, onSelect: (T) -> Unit, label: String, modifier: Modifier = Modifier) {
    if (isLargeText()) {
        RcChipGroup(options, selected, onSelect, label, modifier)
    } else {
        RcSegmented(options, selected, onSelect, label, modifier)
    }
}

/** Two or three buttons beside each other; below each other when the text is very large. */
@Composable
internal fun ButtonRow(modifier: Modifier = Modifier, vararg buttons: @Composable (Modifier) -> Unit) {
    if (isLargeText()) {
        Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8)) { buttons.forEach { it(Modifier.fillMaxWidth()) } }
    } else {
        Row(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8)) { buttons.forEach { it(Modifier.weight(1f)) } }
    }
}

/** A sentence that explains the choice above it. */
@Composable
internal fun Hint(text: String, modifier: Modifier = Modifier) {
    RcText(text, RcTextRole.Ui, modifier.fillMaxWidth(), color = RcTheme.colors.textSoft)
}

/** Under a main button: why it does not work, or what to know. */
@Composable
internal fun ButtonNote(text: String, modifier: Modifier = Modifier, color: Color = RcTheme.colors.textSoft) {
    RcText(text, RcTextRole.Caption, modifier, color = color, textAlign = TextAlign.Center)
}

/** The seconds until [until], a moment of the server's clock. It counts down by itself. */
@Composable
internal fun secondsLeft(until: Long?): Int {
    val clock = LocalAppServices.current.clock
    val left by produceState(until?.let { secondsUntil(it, clock.nowMillis()) } ?: 0, until) {
        while (until != null) {
            val millis = until - clock.nowMillis()
            value = secondsUntil(until, clock.nowMillis())
            if (millis <= 0) break
            delay(((millis - 1) % 1_000) + 1)
        }
    }
    return left
}

/** A name and what it is: "Time  Blitz 5+3 · rated". [detail]: mono, behind the value. */
internal data class Fact(val name: String, val value: String, val detail: String? = null)

/** Names on the left in one column, values on the right. */
@Composable
internal fun FactRows(facts: List<Fact>, modifier: Modifier = Modifier) {
    val value = @Composable { fact: Fact ->
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(fact.value, RcTextRole.ButtonSecondary, Modifier.alignByBaseline(), color = RcTheme.colors.text)
            fact.detail?.let { RcText(it, RcTextRole.Rating, Modifier.alignByBaseline(), color = RcTheme.colors.textSoft) }
        }
    }
    if (isLargeText()) {
        Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
            for (fact in facts) {
                Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(RcSpacing.s2)) {
                    RcOverline(fact.name, heading = false)
                    value(fact)
                }
            }
        }
        return
    }
    Layout(
        content = {
            for (fact in facts) {
                // One element for TalkBack: "Time, Blitz 5+3 · rated".
                RcOverline(
                    fact.name,
                    Modifier.semantics { contentDescription = listOfNotNull(fact.name, fact.value, fact.detail).joinToString(", ") },
                    heading = false,
                )
                Box { value(fact) }
            }
        },
        modifier = modifier.fillMaxWidth(),
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val names = measurables.filterIndexed { index, _ -> index % 2 == 0 }.map { it.measure(loose) }
        val left = (names.maxOfOrNull { it.width } ?: 0) + RcSpacing.s16.roundToPx()
        val values = measurables.filterIndexed { index, _ -> index % 2 == 1 }
            .map { it.measure(loose.copy(maxWidth = (constraints.maxWidth - left).coerceAtLeast(0))) }
        val gap = RcSpacing.s8.roundToPx()
        val heights = names.zip(values) { name, text -> maxOf(name.height, text.height) }
        layout(constraints.maxWidth, heights.sum() + gap * (facts.size - 1).coerceAtLeast(0)) {
            var y = 0
            for (row in facts.indices) {
                names[row].place(0, y + (minOf(heights[row], values[row].height) - names[row].height) / 2)
                values[row].place(left, y)
                y += heights[row] + gap
            }
        }
    }
}

/** The words of a screen with a board: a small heading, a serif title and a sentence. */
@Composable
internal fun StageHeading(
    overline: String,
    title: String,
    modifier: Modifier = Modifier,
    message: String? = null,
    color: Color = RcTheme.colors.textSoft,
    icon: RcIcon? = null,
) {
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s6)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) RcIconImage(icon, tint = color)
            RcOverline(overline, color = color, heading = false)
        }
        RcText(title, RcTextRole.SectionSerif, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        if (message != null) RcText(message, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
    }
}

/** The paywall card in place of a member's part (ruling R12). [purpose]: "A membership lets you …" */
@Composable
internal fun MemberCard(reason: PaywallReason, purpose: String, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    RcCard(modifier.fillMaxWidth().testTag("member-card"), gap = RcSpacing.s12) {
        RcText(MemberText.title(reason), RcTextRole.CardSerif, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        RcText(MemberText.message(reason, purpose), RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
        WideButton(MemberText.button(reason), onOpen)
    }
}

/** A button over the whole width of its place. */
@Composable
internal fun WideButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: RcButtonVariant = RcButtonVariant.Primary,
    icon: RcIcon? = null,
    trailingIcon: RcIcon? = null,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String? = null,
) = RcButton(
    label,
    onClick,
    modifier.fillMaxWidth(),
    variant,
    RcButtonSize.Large,
    icon,
    trailingIcon,
    enabled = enabled,
    loading = loading,
    loadingLabel = loadingLabel,
)

/** A screen that did not load, with a way to try again. [what]: "The Challenge" */
@Composable
internal fun LoadFailed(error: ApiError, what: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    val offline = error.isConnectionProblem
    CenteredState(modifier) {
        RcErrorState(
            title = if (offline) "You’re Offline" else "$what Didn’t Load",
            body = if (offline) "Check your connection and try again." else "Something went wrong on our side. Try again.",
            art = if (offline) RcArt.Offline else RcArt.Error500,
            icon = if (offline) RcIcon.Offline else RcIcon.StatusWarn,
            action = RcAction("Try Again", onClick = onRetry),
        )
    }
}

/** An empty or an error state in the middle of its place, or scrolling when it is higher. */
@Composable
internal fun CenteredState(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.fillMaxSize().background(RcTheme.colors.bg), contentAlignment = Alignment.Center) {
        Box(Modifier.verticalScroll(rememberScrollState()).widthIn(max = STATE_MAX).fillMaxWidth(), Alignment.Center) { content() }
    }
}

private val STATE_MAX: Dp = 560.dp

/** What TalkBack says when something changes without a tap. It draws nothing. */
@Composable
internal fun Announcement(text: String) {
    Box(
        Modifier.semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = text
        },
    )
}

/** Room for a line of text and a control. */
internal val rowMin: Dp get() = RcSize.touchTarget
