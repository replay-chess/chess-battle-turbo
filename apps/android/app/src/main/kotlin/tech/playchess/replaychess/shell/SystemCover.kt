package tech.playchess.replaychess.shell

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

/** What hides every screen, because none of them can work now. */
sealed interface Cover {
    /** The server refuses this version. [storeUrl] null: the app's own page in the store. */
    data class Update(val storeUrl: String?) : Cover

    data class Maintenance(val notice: SystemNotice) : Cover

    /** Signed in, but the account could never be loaded on this phone. */
    data object NoAccount : Cover
}

@Composable
internal fun SystemCover(cover: Cover, onSignOut: () -> Unit) {
    val activity = LocalActivity.current
    BackHandler { activity?.moveTaskToBack(true) }
    Column(
        Modifier
            .fillMaxSize()
            .background(RcTheme.colors.bg)
            // Nothing below may be touched.
            .pointerInput(Unit) {}
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(vertical = RcSpacing.s32),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        when (cover) {
            is Cover.Update -> UpdateCover(cover.storeUrl)
            is Cover.Maintenance -> MaintenanceCover(cover.notice)
            Cover.NoAccount -> NoAccountCover(onSignOut)
        }
    }
}

@Composable
private fun UpdateCover(storeUrl: String?) {
    val openStore = rememberOpenStore()
    RcErrorState(
        title = "Update ReplayChess",
        body = "This version is too old to talk to our server. Nothing you’ve played or saved is affected.",
        art = RcArt.Update,
        action = RcAction("Update") { openStore(storeUrl) },
    )
}

@Composable
internal fun rememberOpenStore(): (String?) -> Unit {
    val navigator = LocalNavigator.current
    val activity = LocalActivity.current
    return { url -> navigator.openSystemURL(url ?: "https://play.google.com/store/apps/details?id=${activity?.packageName}") }
}

@Composable
private fun MaintenanceCover(notice: SystemNotice) {
    val services = LocalAppServices.current
    val navigator = LocalNavigator.current
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var now by remember { mutableLongStateOf(services.clock.nowMillis()) }
    val end = remember(notice) { instant(notice.endsAt) }
    LaunchedEffect(notice, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var askedAt = services.clock.nowMillis()
            while (true) {
                now = services.clock.nowMillis()
                val isOver = end != null && now >= end.toEpochMilli()
                if (isOver && now - askedAt >= POLL_MILLIS) {
                    askedAt = now
                    launch { services.system.refresh() }
                }
                delay(1_000 - now % 1_000)
            }
        }
    }
    val left = end?.let { Duration.between(Instant.ofEpochMilli(now), it) }?.takeIf { it > Duration.ZERO }
    val lead = when {
        left != null -> "Back around ${clockText(end, ZoneId.systemDefault())}. Nothing you’ve played or saved is affected."
        notice.statusUrl != null -> "Taking longer than planned. Check the status page."
        else -> "Taking longer than planned. We’ll be back shortly."
    }
    RcErrorState(
        title = "ReplayChess Is Getting an Upgrade",
        body = listOf(notice.message.trim(), lead).filter(String::isNotEmpty).joinToString(" "),
        art = RcArt.Maintenance,
        action = RcAction("Try Again") { scope.launch { services.system.refresh() } },
        link = notice.statusUrl?.let { url -> RcAction("Status Page") { navigator.openSystemURL(url) } },
    )
    if (left != null) {
        // The text above says when; a screen reader must not count the seconds.
        Text(
            "${countdownText(left)} until we’re back",
            Modifier.clearAndSetSemantics {},
            color = RcTheme.colors.textSoft,
            style = RcTheme.type.body,
        )
    }
}

@Composable
private fun NoAccountCover(onSignOut: () -> Unit) {
    val services = LocalAppServices.current
    val scope = rememberCoroutineScope()
    RcErrorState(
        title = "Couldn’t Load Your Account",
        body = "Check your connection and try again.",
        art = RcArt.Offline,
        action = RcAction("Try Again") { scope.launch { services.session.refresh() } },
        link = RcAction("Sign Out", onClick = onSignOut),
    )
}

private const val POLL_MILLIS = 15_000L
