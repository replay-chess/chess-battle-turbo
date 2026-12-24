package tech.playchess.replaychess.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Stands in for a route that no feature has registered. It says so, and shows which address led here. */
@Composable
internal fun MissingScreen(route: AppRoute) = Column(
    Modifier
        .fillMaxSize()
        .safeDrawingPadding()
        .verticalScroll(rememberScrollState())
        .padding(RcSpacing.screenMargin),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) {
    Text(route.label, Modifier.semantics { heading() }, color = RcTheme.colors.text, style = RcTheme.type.title)
    Text("This screen is not in the app yet.", color = RcTheme.colors.textSoft, style = RcTheme.type.body)
    route.webPath?.let { Text(it, color = RcTheme.colors.textSoft, style = RcTheme.type.rating) }
}
