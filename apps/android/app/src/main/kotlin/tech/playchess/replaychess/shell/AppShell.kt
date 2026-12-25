package tech.playchess.replaychess.shell

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.LocalStepUp
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.haptic.LocalRcHaptics
import tech.playchess.replaychess.core.designsystem.haptic.RcHaptics
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.UserToast
import tech.playchess.replaychess.navigation.Gate
import tech.playchess.replaychess.navigation.openOutside
import java.time.Instant
import java.time.ZoneId

/** The screens, the tab bar over them, and everything that floats. */
@Composable
internal fun AppShell(model: ShellViewModel, state: ShellState, haptics: RcHaptics) {
    val navigator = model.navigator
    val overlays = remember { OverlayState() }
    val colors = RcTheme.colors
    CompositionLocalProvider(
        LocalAppServices provides model.services,
        LocalNavigator provides navigator,
        LocalStepUp provides model.services.stepUp,
        LocalRcOverlays provides overlays,
        LocalBoardStyle provides state.board,
        LocalRcHaptics provides haptics,
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .background(colors.bg)
                .semantics { testTagsAsResourceId = true },
        ) {
            // Nothing hides a running game, except a server that does not answer this version any more.
            val cover = state.cover?.takeIf { it is Cover.Update || !navigator.showsGame }
            // Under a cover the screens keep their state, but nothing reads them out.
            Box(if (cover == null) Modifier else Modifier.clearAndSetSemantics {}) {
                ScreenStack(navigator, model.screens, state.user) { ShellBanners(model, state) }
            }
            val tabsVisible = cover == null && navigator.gate == Gate.Open && navigator.current.route.chrome != RouteChrome.Immersive
            AppTabBar(
                current = navigator.tab,
                // The server sends it only while the weakness profile is switched on.
                trainDot = state.badges.weaknessReady,
                visible = tabsVisible,
                onSelect = navigator::switchTab,
                modifier = Modifier.align(Alignment.BottomCenter),
            )
            cover?.let { SystemCover(it, onSignOut = model::signOut) }
            OverlayHost(overlays, aboveTabs = tabsVisible)
        }
        navigator.sheet?.let { route -> RouteSheet(route, model, state) }
        model.screens.layers.forEach { it() }
    }

    LaunchedEffect(model) {
        model.messages.collect { message ->
            // During a game nothing may lead away from it.
            val action = message.action?.takeIf { !navigator.showsGame }
            val toast = RcToast(message.text, message.kind.look, action?.label) { action?.let { navigator.push(it.route) } }
            overlays.toast(toast, message.millis ?: toast.kind.millis)
        }
    }
    LaunchedEffect(state.signedIn) {
        // What floats belongs to the person who has just left.
        if (!state.signedIn) overlays.clear()
    }

    val activity = LocalActivity.current
    val dark by rememberUpdatedState(colors.isDark)
    val barColor by rememberUpdatedState(colors.bg.toArgb())
    LaunchedEffect(navigator, activity) {
        navigator.outsideLinks.collect { target ->
            if (activity?.openOutside(target, dark, barColor) != true) {
                overlays.toast(RcToast("No app on this phone can open that link.", RcToastKind.Error))
            }
        }
    }
}

/** Under the top bar: a notice of the server, or a newer version of the app. Never over a game, which has no top bar. */
@Composable
private fun ShellBanners(model: ShellViewModel, state: ShellState) {
    model.screens.notices.forEach { it() }
    val notice = remember(state.notice) {
        state.notice?.banner(Instant.ofEpochMilli(model.services.clock.nowMillis()), ZoneId.systemDefault())
    }
    val update = state.newVersion
    when {
        notice != null && notice.key !in model.closedNotices -> RcBanner(
            notice.text,
            tone = notice.tone,
            onClose = if (notice.canClose) ({ model.closedNotices += notice.key }) else null,
        )
        update != null && NEW_VERSION !in model.closedNotices -> {
            val openStore = rememberOpenStore()
            RcBanner(
                "A new version of ReplayChess is ready.",
                actionLabel = "Update",
                onAction = { openStore(update.storeUrl) },
                onClose = { model.closedNotices += NEW_VERSION },
            )
        }
    }
}

private const val NEW_VERSION = "new-version"

private val UserToast.Kind.look: RcToastKind
    get() = when (this) {
        UserToast.Kind.Info -> RcToastKind.Info
        UserToast.Kind.Success -> RcToastKind.Success
        UserToast.Kind.Achievement -> RcToastKind.Achievement
    }
