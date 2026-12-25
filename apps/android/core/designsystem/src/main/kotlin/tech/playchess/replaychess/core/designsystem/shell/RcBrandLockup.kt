package tech.playchess.replaychess.core.designsystem.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.designsystem.generated.RcBrand
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The logo and the name, as in the top bar (`05` section 10). For the bars, and for screens that draw their own head:
 * sign-in, sign-up, onboarding.
 *
 * The small mark stands in a slot of 28 because the web's picture has that size with wide empty edges: mark and name have
 * the same size and the same place as on the web. It stands on the baseline of the name, as high as its capitals.
 */
@Composable
fun RcBrandLockup(modifier: Modifier = Modifier) = Row(
    modifier.semantics(mergeDescendants = true) {},
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) {
    val colors = RcTheme.colors
    val markHeight = with(LocalDensity.current) { RcSize.brandBar.roundToPx() }
    Box(
        Modifier.size(RcSize.brandBarSlot).alignBy { (it.measuredHeight + markHeight) / 2 },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(RcBrand.Small.res(colors.isDark)),
            contentDescription = null,
            modifier = Modifier.size(RcSize.brandBar),
            tint = colors.text,
        )
    }
    Text("ReplayChess", Modifier.alignByBaseline(), color = colors.text, style = RcTheme.type.wordmark, maxLines = 1)
}
