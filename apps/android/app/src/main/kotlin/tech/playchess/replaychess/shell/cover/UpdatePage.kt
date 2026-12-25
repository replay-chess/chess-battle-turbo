package tech.playchess.replaychess.shell.cover

import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** This version is too old for the server (ruling R10). */
@Composable
internal fun UpdatePage(config: AppConfig, onStore: () -> Unit) = SystemPage {
    val services = LocalAppServices.current
    val scope = rememberCoroutineScope()
    var isAsking by remember { mutableStateOf(false) }
    val colors = RcTheme.colors
    RcArtImage(RcArt.Update)
    RcText("Update ReplayChess to Keep Playing", RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
    RcText(
        "This version is too old for our servers. The update takes a minute, and your games, reviews and mistakes stay as they are.",
        RcTextRole.Body,
        color = colors.textSoft,
    )
    RcButton("Open Google Play", onStore, size = RcButtonSize.Large, trailingIcon = RcIcon.ExternalLink)
    // The update replaces the app. This is for a limit that was lowered again.
    RcButton(
        "Check Again",
        {
            isAsking = true
            scope.launch {
                services.system.refresh()
                isAsking = false
            }
        },
        variant = RcButtonVariant.Text,
        loading = isAsking,
    )
    RcText("ReplayChess ${config.versionName} (${config.versionCode})", RcTextRole.Caption, color = colors.textSoft)
}
