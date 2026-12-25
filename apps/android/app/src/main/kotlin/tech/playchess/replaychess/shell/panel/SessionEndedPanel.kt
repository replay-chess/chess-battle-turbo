package tech.playchess.replaychess.shell.panel

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconDisc
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.Panel

/**
 * "You've Been Signed Out", above the sign-in screen (`02` section 2.4). Only its two buttons end it.
 *
 * @param place the screen that comes back after signing in again
 * @param onClose false: somebody else signs in, and starts at Home
 */
@Composable
internal fun SessionEndedPanel(place: AppRoute?, onClose: (keepsPlace: Boolean) -> Unit) = Panel(gap = RcSpacing.s12) {
    val colors = RcTheme.colors
    val isGame = place is AppRoute.Game
    // This sheet cannot be dragged, so it has no handle that keeps the top free.
    RcIconDisc(RcIcon.MovesLocked, Modifier.padding(top = RcSpacing.s16))
    RcText("You’ve Been Signed Out", RcTextRole.Heading, Modifier.testTag("session-ended").semantics { heading() }, color = colors.text)
    RcText(
        if (isGame) {
            "Your session ended, and your game goes on. Sign in to get back to the board."
        } else {
            "Your session expired. Sign in to continue where you left off."
        },
        RcTextRole.Body,
        color = colors.textSoft,
    )
    if (place != null && !isGame) RcText("Returns to ${place.label}", RcTextRole.Rating, color = colors.textSoft)
    Column(
        Modifier.fillMaxWidth().padding(top = RcSpacing.s4),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        RcButton("Sign In Again", { onClose(true) }, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
        RcButton("Use a Different Account", { onClose(false) }, variant = RcButtonVariant.Text)
    }
}
