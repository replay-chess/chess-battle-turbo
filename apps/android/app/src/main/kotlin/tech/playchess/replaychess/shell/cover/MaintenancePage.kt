package tech.playchess.replaychess.shell.cover

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.SavedRows
import tech.playchess.replaychess.shell.ShellState
import tech.playchess.replaychess.shell.clockText
import tech.playchess.replaychess.shell.countdownText
import tech.playchess.replaychess.shell.instant
import tech.playchess.replaychess.shell.rememberNow
import tech.playchess.replaychess.shell.rememberSavedThings
import tech.playchess.replaychess.shell.share
import tech.playchess.replaychess.shell.statusPage
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

/**
 * The whole service is closed for planned work (`11` section 12). What works without the server stays within reach, and the
 * page goes away by itself when the work is over.
 */
@Composable
internal fun MaintenancePage(notice: SystemNotice, state: ShellState, onOpen: (AppRoute) -> Unit) = SystemPage {
    val services = LocalAppServices.current
    val colors = RcTheme.colors
    val now by rememberNow(services.clock, stepMillis = 1_000)
    val end = remember(notice) { instant(notice.endsAt) }
    val left = end?.let { Duration.between(Instant.ofEpochMilli(now), it) }?.takeIf { it > Duration.ZERO }
    RcArtImage(RcArt.Maintenance)
    RcTag("Scheduled maintenance", style = RcTagStyle.Medium, icon = RcIcon.Maintenance)
    RcText("ReplayChess Is Getting an Upgrade", RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
    val back = end?.let { "Back around ${clockText(it, ZoneId.systemDefault())}." }.orEmpty()
    RcText(
        listOf(notice.message.trim(), back, "Nothing you’ve played or saved is affected.").filter(String::isNotEmpty).joinToString(" "),
        RcTextRole.Body,
        color = colors.textSoft,
    )
    if (left != null) Countdown(notice, left, Instant.ofEpochMilli(now)) else Overrun(notice)
    if (state.session is SessionState.SignedIn) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcOverline("Still works on this device")
            SavedRows(rememberSavedThings(), onOpen)
        }
    }
    notice.statusPage?.let { url ->
        val navigator = LocalNavigator.current
        RcButton("Status Page", { navigator.openSystemURL(url) }, variant = RcButtonVariant.Secondary, trailingIcon = RcIcon.ExternalLink)
    }
}

@Composable
private fun Countdown(notice: SystemNotice, left: Duration, now: Instant) {
    val colors = RcTheme.colors
    val minutes = left.plusSeconds(59).toMinutes()
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        Row(
            Modifier.clearAndSetSemantics { contentDescription = "Time until we are back: $minutes minutes" },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            RcText(countdownText(left), RcTextRole.StatNumber, Modifier.alignByBaseline(), color = colors.text)
            RcText("until we’re back", RcTextRole.Overline, Modifier.alignByBaseline(), color = colors.textSoft)
        }
        RcProgressBar(notice.share(now), label = "Maintenance")
    }
    // A screen reader hears it now and then, and not every second.
    val step = (minutes + ANNOUNCED_MINUTES - 1) / ANNOUNCED_MINUTES * ANNOUNCED_MINUTES
    Box(
        Modifier.clearAndSetSemantics {
            contentDescription = "About $step minutes until we’re back"
            liveRegion = LiveRegionMode.Polite
        },
    )
}

@Composable
private fun Overrun(notice: SystemNotice) {
    val services = LocalAppServices.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(services, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(ASKS_EVERY_MILLIS)
                services.system.refresh()
            }
        }
    }
    val hope = if (notice.statusPage == null) "We’ll be back shortly." else "Check the status page."
    RcText("Taking longer than planned. $hope", RcTextRole.Body, color = RcTheme.colors.text)
}

private const val ASKS_EVERY_MILLIS = 15_000L
private const val ANNOUNCED_MINUTES = 5
