package tech.playchess.replaychess.feature.profile.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RC_CHROME_MAX_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The widest a page gets on a tablet. */
internal val PageWidth: Dp = 720.dp

/** From here on things that stand side by side go below each other. */
internal val isLargeText: Boolean
    @Composable @ReadOnlyComposable
    get() = LocalDensity.current.fontScale > RC_CHROME_MAX_FONT_SCALE

/** One piece of a page: centred, not wider than a page, with the margin of the screen. */
internal fun Modifier.onPage(width: Dp = PageWidth): Modifier =
    fillMaxWidth().wrapContentWidth().widthIn(max = width).fillMaxWidth().padding(horizontal = RcSpacing.screenMargin)

/** Buttons of the same width side by side. With large text below each other, so that no label is cut. */
@Composable
internal fun ButtonRow(modifier: Modifier = Modifier, vararg buttons: @Composable (Modifier) -> Unit) {
    if (isLargeText) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.targetGap)) {
            buttons.forEach { it(Modifier.fillMaxWidth()) }
        }
    } else {
        Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RcSpacing.targetGap)) {
            buttons.forEach { it(Modifier.weight(1f)) }
        }
    }
}

/** The person's picture, or the initials until it is there. */
@Composable
internal fun PlayerAvatar(name: String, seed: String, url: String?, size: Dp, modifier: Modifier = Modifier) {
    if (url == null) return RcAvatarView(name, modifier, size, seed)
    val painter = rememberAsyncImagePainter(url)
    val state by painter.state.collectAsState()
    RcAvatarView(name, modifier, size, seed, picture = painter.takeIf { state is AsyncImagePainter.State.Success })
}

/** A name over a part of the page, with a link at its end. */
@Composable
internal fun PartHeader(title: String, link: String, onClick: () -> Unit, modifier: Modifier = Modifier) = Row(
    modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    RcOverline(title, Modifier.weight(1f))
    TextLink(link, onClick, description = "$link $title")
}

/** Underlined words that open something, with a target of 48. */
@Composable
internal fun TextLink(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, description: String = label) = Box(
    modifier
        .heightIn(min = RcSize.touchTarget)
        .widthIn(min = RcSize.touchTarget)
        .clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = description },
    contentAlignment = Alignment.CenterEnd,
) {
    Text(
        label,
        color = RcTheme.colors.text,
        style = RcTheme.type.ui.copy(textDecoration = TextDecoration.Underline),
    )
}

/** One part of the page did not load. The rest stays. */
@Composable
internal fun PartError(onRetry: () -> Unit, modifier: Modifier = Modifier, text: String = "Couldn't load this tab.") = Column(
    modifier.fillMaxWidth().padding(vertical = RcSpacing.s16),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
) {
    RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
    RcButton("Try Again", onRetry, variant = RcButtonVariant.Secondary)
}

/** Pull down to load again. */
@Composable
internal fun Refreshable(refreshing: Boolean, onRefresh: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val pull = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = onRefresh,
        modifier = modifier,
        state = pull,
        indicator = {
            PullToRefreshDefaults.IndicatorBox(
                state = pull,
                isRefreshing = refreshing,
                modifier = Modifier.align(Alignment.TopCenter),
                shape = RectangleShape,
                containerColor = RcTheme.colors.surface,
                elevation = 1.dp,
            ) { RcSpinner(size = RcSize.iconTab, still = !refreshing) }
        },
    ) { content() }
}
