package tech.playchess.replaychess.core.data.nav

import androidx.compose.runtime.ProvidableCompositionLocal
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

    /** Puts [route] in the place of the current screen: a queue that becomes a game, a rematch. Back skips the old one. */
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
     * Opens a link from an answer of the API, a push message or a text: a screen when we have one, our own pages in the
     * in-app browser, everything else outside the app. False when the link is empty or not a web link.
     */
    fun open(link: String): Boolean

    /** Leaves the app: the browser, the mail app, a store page. */
    fun openSystemURL(url: String)
}

val LocalNavigator: ProvidableCompositionLocal<Navigator> =
    staticCompositionLocalOf { error("LocalNavigator is only set inside the app shell") }
