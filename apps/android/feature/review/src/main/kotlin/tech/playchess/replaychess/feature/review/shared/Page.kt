package tech.playchess.replaychess.feature.review.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.shell.RcToastInset
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The window of a review page: the bar at the top, clear of the status bar, and [content] below it down to the edge. */
@Composable
internal fun ReviewWindow(title: String, content: @Composable ColumnScope.() -> Unit) {
    val navigator = LocalNavigator.current
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        RcTopBar(title = title, leading = { RcBackButton(null, navigator::pop) })
        content()
    }
}

/** Scrolling words and cards, as wide as a line can be read, and one button that stays at the bottom. */
@Composable
internal fun ColumnScope.ReviewPage(primary: RcAction? = null, loadingLabel: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            Modifier
                .widthIn(max = PageWidth)
                .fillMaxWidth()
                .padding(RcSpacing.screenMargin)
                .then(if (primary == null) Modifier.bottomInset() else Modifier),
            content = content,
        )
    }
    if (primary != null) {
        RcToastInset(RcSize.reviewBar)
        Box(
            Modifier
                .fillMaxWidth()
                .background(RcTheme.colors.surface)
                .rcEdges(RcTheme.colors.border, top = true)
                .bottomInset()
                .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
            contentAlignment = Alignment.Center,
        ) {
            RcButton(
                primary.label,
                primary.onClick,
                Modifier.widthIn(max = PageWidth - RcSpacing.screenMargin * 2).fillMaxWidth(),
                size = RcButtonSize.Large,
                icon = primary.icon,
                enabled = primary.enabled,
                loading = primary.loading,
                loadingLabel = loadingLabel,
            )
        }
    }
}

@Composable
internal fun Modifier.bottomInset(): Modifier = windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))

private val PageWidth = 640.dp
