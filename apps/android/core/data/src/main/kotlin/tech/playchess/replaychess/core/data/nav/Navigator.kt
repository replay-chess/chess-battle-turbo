package tech.playchess.replaychess.core.data.nav

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason

/** How a screen opens another one. The app shell implements it. Call it on the main thread. */
interface Navigator {
    /** Opens [route] on top of the current screen. The root of a tab switches to that tab instead. */
    fun push(route: AppRoute)

    /** Opens [route] as something to finish or close: a bottom sheet for `RouteChrome.Sheet`, else a screen from below. */
    fun present(route: AppRoute)

    /**
     * Puts [route] in the place of the current screen: a queue that becomes a game, a rematch. Back skips the old one. When the
     * screen below is [route] already, it goes back to that one.
     */
    fun replace(route: AppRoute)

    /** Closes the current sheet or screen. Does nothing on the first screen of the app. */
    fun pop()

    /** Shows [tab] as it was left. When it is already shown, goes back to its first screen. */
    fun switchTab(tab: AppTab)

    /**
     * How often the first screen of [tab] was asked for with [push] while it was already there. A first screen with sections
     * goes to the section of its route when this number grows: the person may have moved to another one since. Compose state.
     */
    fun timesReopened(tab: AppTab): Int = 0

    /** The membership screen. Use it only when a member feature was asked for (ruling R12). */
    fun showPaywall(reason: PaywallReason = PaywallReason.Required)

    /**
     * Opens a link from an answer of the API, a push message or a text: a screen when we have one, everything else outside the
     * app. False when the link is empty or not a web link.
     */
    fun open(link: String): Boolean

    /** Leaves the app: the browser, the mail app, a store page. */
    fun openSystemURL(url: String)

    /** Where the person wanted to go when the app asked them to sign in. The app opens it after the sign-in. */
    val routeAfterSignIn: AppRoute? get() = null
}

val LocalNavigator: ProvidableCompositionLocal<Navigator> =
    staticCompositionLocalOf { error("LocalNavigator is only set inside the app shell") }

/** Counts the taps on the tab whose first screen is open already. Use [OnTabReselected]. */
val LocalTabReselects: ProvidableCompositionLocal<Int> = compositionLocalOf { 0 }

/**
 * For the first screen of a tab: a tap on the tab that is open already goes to its top.
 *
 * ```
 * OnTabReselected { list.animateScrollToItem(0) }
 * ```
 */
@Composable
fun OnTabReselected(action: suspend () -> Unit) {
    val count = LocalTabReselects.current
    val latest by rememberUpdatedState(action)
    var seen by remember { mutableIntStateOf(count) }
    LaunchedEffect(count) {
        if (count == seen) return@LaunchedEffect
        seen = count
        latest()
    }
}

/** True inside the first screen of a stack: there is nothing to go back to, so it draws no X and no arrow. */
val LocalIsFirstScreen: ProvidableCompositionLocal<Boolean> = staticCompositionLocalOf { false }
