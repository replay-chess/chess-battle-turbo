package tech.playchess.replaychess.shell.panel

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcIconDisc
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.shell.Panel
import tech.playchess.replaychess.shell.SavedRows
import tech.playchess.replaychess.shell.rememberSavedThings

/** Behind the "Offline" chip: what works now and what does not. It closes by itself when the connection is back. */
@Composable
internal fun OfflinePanel(isOffline: Boolean, navigator: AppNavigator) {
    val colors = RcTheme.colors
    LaunchedEffect(isOffline) { if (!isOffline) navigator.closeSheet() }
    Panel(gap = RcSpacing.s16) {
        RcIconDisc(RcIcon.Offline)
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcText("You’re Offline", RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
            RcText(
                "These still work without a connection. What you do here is sent when you’re back online.",
                RcTextRole.Body,
                color = colors.textSoft,
            )
        }
        SavedRows(rememberSavedThings(), navigator::show)
        Column(Modifier.background(colors.fill)) {
            NeedsConnection("Find an Opponent", RcIcon.Players)
            RcDivider()
            NeedsConnection("Challenge a Friend", RcIcon.CopyLink)
            RcDivider()
            NeedsConnection("Ask the Coach", RcIcon.AskCoach)
        }
    }
}

@Composable
private fun NeedsConnection(title: String, icon: RcIcon) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.rowSettings)
        .semantics(mergeDescendants = true) {}
        .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s8),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    verticalAlignment = Alignment.CenterVertically,
) {
    val colors = RcTheme.colors
    RcIconImage(icon, size = RcSize.iconTab, tint = colors.textSoft)
    // Beside each other where both fit, and below each other in large text.
    FlowRow(
        Modifier.weight(1f),
        horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(title, RcTextRole.Body, color = colors.textSoft)
        RcText("Needs a connection", RcTextRole.Overline, color = colors.textSoft)
    }
}
