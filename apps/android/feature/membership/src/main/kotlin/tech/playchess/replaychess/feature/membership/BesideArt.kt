package tech.playchess.replaychess.feature.membership

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing

/** Words with a picture at their right. Large letters need the whole width, so the picture goes. */
@Composable
internal fun BesideArt(art: RcArt?, gap: Dp, content: @Composable ColumnScope.() -> Unit) = Row(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(gap), content = content)
    if (art != null && LocalDensity.current.fontScale < LARGE_TEXT) RcArtImage(art, size = 96.dp)
}

/** From here on two things do not fit beside each other. */
internal const val LARGE_TEXT = 1.5f
