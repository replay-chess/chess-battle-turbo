package tech.playchess.replaychess.feature.tournaments.support

import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind

/** Where a view model sends its screen. */
internal sealed interface Go {
    data class Push(val route: AppRoute) : Go

    data class Present(val route: AppRoute) : Go

    data class Replace(val route: AppRoute) : Go

    data class Paywall(val reason: PaywallReason) : Go

    /** The system's share sheet. */
    data class Share(val text: String, val url: String) : Go

    data class Say(val text: String, val kind: RcToastKind = RcToastKind.Info) : Go
}

/** Nothing gets lost while the screen is away: it is followed when the screen is there again. */
internal class Ways {
    private val channel = Channel<Go>(Channel.UNLIMITED)
    val flow: Flow<Go> = channel.receiveAsFlow()

    fun go(way: Go) {
        channel.trySend(way)
    }
}

/** Follows the view model while its screen is the one on top. */
@Composable
internal fun FollowWays(ways: Ways) {
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(ways, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            ways.flow.collect { way ->
                when (way) {
                    is Go.Push -> navigator.push(way.route)
                    is Go.Present -> navigator.present(way.route)
                    is Go.Replace -> navigator.replace(way.route)
                    is Go.Paywall -> navigator.showPaywall(way.reason)
                    is Go.Share -> {
                        val send = Intent(Intent.ACTION_SEND)
                            .setType("text/plain")
                            .putExtra(Intent.EXTRA_TEXT, "${way.text} ${way.url}")
                            .putExtra(Intent.EXTRA_TITLE, way.text)
                        context.startActivity(Intent.createChooser(send, null))
                    }
                    is Go.Say -> overlays.toast(RcToast(way.text, way.kind))
                }
            }
        }
    }
}
