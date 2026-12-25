package tech.playchess.replaychess.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.BuildConfig
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.shell.cover.NotFoundScreen

/**
 * Stands in for a route that no feature has registered. A debug build says so, and shows which address led here. Nobody else
 * ever sees that: a release build has the page for dead links.
 */
@Composable
internal fun MissingScreen(route: AppRoute, navigator: AppNavigator) {
    if (!BuildConfig.DEBUG) return NotFoundScreen(route.webPath.orEmpty(), navigator)
    val colors = RcTheme.colors
    Column(
        Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(RcSpacing.screenMargin),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        RcText(route.label, RcTextRole.Title, Modifier.semantics { heading() }, color = colors.text)
        RcText("This screen is not in the app yet.", RcTextRole.Body, color = colors.textSoft)
        route.webPath?.let { RcText(it, RcTextRole.Rating, color = colors.textSoft) }
    }
}
