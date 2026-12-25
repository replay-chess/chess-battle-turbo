package tech.playchess.replaychess.shell

import androidx.compose.runtime.Composable
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.shell.panel.AccountPanel
import tech.playchess.replaychess.shell.panel.NotificationPanel
import tech.playchess.replaychess.shell.panel.OfflinePanel
import tech.playchess.replaychess.shell.panel.PrivacyPanel
import tech.playchess.replaychess.shell.panel.SessionEndedPanel

/**
 * The routes with `RouteChrome.Sheet`, and the message that the session is over. A feature can draw a route itself by
 * registering a screen for it; that one gets the whole width of the sheet and scrolls by itself.
 */
@Composable
internal fun RouteSheets(model: ShellViewModel, state: ShellState) {
    val navigator = model.navigator
    SheetSlot(navigator.sheet, onDismiss = navigator::closeSheet, title = { it.sheetTitle }) { route ->
        val registered = model.screens.contentFor(route)
        when {
            registered != null -> registered(route)
            route == AppRoute.AccountMenu -> AccountPanel(model, state)
            route == AppRoute.PrivacyChoices -> PrivacyPanel()
            route == AppRoute.Offline -> OfflinePanel(state.isOffline, navigator)
            route is AppRoute.NotificationPrompt -> NotificationPanel()
            else -> MissingScreen(route, navigator)
        }
    }
    val ended = state.ended?.takeIf { state.session == SessionState.SignedOut }
    SheetSlot(ended, onDismiss = {}, dismissible = false) {
        SessionEndedPanel(navigator.placeRoute, onClose = model::closeEndedSession)
    }
}

/** The questions have a title of their own, in the serif. */
private val AppRoute.sheetTitle: String?
    get() = when (this) {
        AppRoute.AccountMenu, AppRoute.PrivacyChoices -> label
        else -> null
    }
