package tech.playchess.replaychess.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.isTabRoot
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.time.Instant
import java.time.ZoneId

/** True while the chip of [NoticeArea] is there: also for the moment in which it says "Back online". */
@Composable
internal fun rememberSaysOffline(isOffline: Boolean): Boolean {
    var saysIt by remember { mutableStateOf(isOffline) }
    LaunchedEffect(isOffline) {
        if (!isOffline) delay(ChipLeavesMillis)
        saysIt = isOffline
    }
    return isOffline || saysIt
}

private const val ChipLeavesMillis = 4_500L

/**
 * What the app itself has to say, between the top bar and the screen: planned work, a newer version, the connection. It takes
 * room and never lies over the screen. A game has no top bar and none of this.
 */
@Composable
internal fun NoticeArea(route: AppRoute, model: ShellViewModel, state: ShellState) {
    val now by rememberNow(model.services.clock, stepMillis = 60_000)
    val notice = state.server.notice?.banner(Instant.ofEpochMilli(now), ZoneId.systemDefault())?.takeIf { it.key !in state.device.closedNotices }
    val update = state.server.newVersion?.takeIf { route == AppRoute.Home && it.minVersion != state.device.closedVersion }
    Column(Modifier.background(RcTheme.colors.bg)) {
        // A payment that failed, from the feature that knows about it.
        model.screens.notices.forEach { it() }
        if (notice != null) {
            RcBanner(
                notice.text,
                Modifier.testTag("notice-maintenance"),
                tone = notice.tone,
                onClose = if (notice.canClose) ({ model.closeNotice(notice.key) }) else null,
            )
        }
        if (update != null) {
            RcBanner(
                "A new version of ReplayChess is ready.",
                Modifier.testTag("notice-update"),
                actionLabel = "Update",
                onAction = { model.openStore(update.storeUrl) },
                onClose = { model.closeNewVersion(update) },
            )
        }
        if (route.isTabRoot) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .then(
                        if (state.isOffline) {
                            Modifier.clickable(role = Role.Button, onClickLabel = "Show what works without a connection") {
                                model.navigator.present(AppRoute.Offline)
                            }
                        } else {
                            Modifier
                        },
                    )
                    .testTag("offline-chip"),
                contentAlignment = Alignment.Center,
            ) { RcOfflineChip(online = !state.isOffline, Modifier.padding(vertical = ChipMargin)) }
        }
    }
}

/** With the chip, which is 28 high, a target of 48. */
private val ChipMargin = RcSpacing.s8 + RcSpacing.s2

/** The time of the server, new at every full step while the app is on the screen. */
@Composable
internal fun rememberNow(clock: ServerClock, stepMillis: Long) = remember(clock) { mutableLongStateOf(clock.nowMillis()) }.also { now ->
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(clock, lifecycle, stepMillis) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now.longValue = clock.nowMillis()
                delay(stepMillis - now.longValue % stepMillis)
            }
        }
    }
}
