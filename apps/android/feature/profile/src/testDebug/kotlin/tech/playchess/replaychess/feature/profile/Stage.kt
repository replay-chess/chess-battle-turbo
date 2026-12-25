package tech.playchess.replaychess.feature.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Writes down where the screens wanted to go. */
internal class FakeNavigator : Navigator {
    val calls = mutableListOf<Any>()

    override fun push(route: AppRoute) {
        calls += route
    }

    override fun present(route: AppRoute) {
        calls += route
    }

    override fun replace(route: AppRoute) {
        calls += route
    }

    override fun pop() {
        calls += "pop"
    }

    override fun switchTab(tab: AppTab) {
        calls += tab
    }

    override fun showPaywall(reason: PaywallReason) {
        calls += reason
    }

    override fun open(link: String): Boolean {
        calls += link
        return true
    }

    override fun openSystemURL(url: String) {
        calls += url
    }
}

internal class FakeOverlays : RcOverlays {
    val toasts = mutableListOf<RcToast>()
    val dialogs = mutableListOf<RcDialog>()

    override fun toast(toast: RcToast) {
        toasts += toast
    }

    override fun dialog(dialog: RcDialog) {
        dialogs += dialog
    }

    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit

    override fun closeSheet() = Unit

    override fun clear() = Unit
}

internal class FakeSession(state: SessionState = SessionState.SignedOut) : SessionStore {
    override val state = MutableStateFlow(state)
    var refreshes = 0

    override suspend fun refresh() {
        refreshes++
    }

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }

    companion object {
        /** The person of a scenario. */
        fun of(api: FixtureApi): FakeSession = FakeSession(SessionState.SignedIn(runBlocking { api.send(MeApi.me()).data }))
    }
}

/** A screen as in the app: theme, text size, and what the shell provides. */
@Composable
internal fun Stage(
    dark: Boolean = false,
    fontScale: Float = 1f,
    navigator: Navigator = FakeNavigator(),
    overlays: RcOverlays = FakeOverlays(),
    content: @Composable () -> Unit,
) = CompositionLocalProvider(
    LocalNavigator provides navigator,
    LocalRcOverlays provides overlays,
    LocalDensity provides Density(LocalDensity.current.density, fontScale),
) {
    RcTheme(dark = dark) { Box(Modifier.background(RcTheme.colors.bg)) { content() } }
}
