package tech.playchess.replaychess.shell

import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.tappableElement
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.LocalStepUp
import tech.playchess.replaychess.core.designsystem.component.RcTabBar
import tech.playchess.replaychess.core.designsystem.component.RcToastHost
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.haptic.LocalRcHaptics
import tech.playchess.replaychess.core.designsystem.haptic.RcHaptics
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.LocalRcToastInsets
import tech.playchess.replaychess.core.designsystem.shell.LocalRcToasts
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastInsets
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.UserToast
import tech.playchess.replaychess.navigation.Gate
import tech.playchess.replaychess.navigation.openOutside
import tech.playchess.replaychess.shell.cover.SystemCover
import tech.playchess.replaychess.shell.panel.ConsentCard

/** The screens, the bars around them, and everything that floats. */
@Composable
internal fun AppShell(model: ShellViewModel, state: ShellState, haptics: RcHaptics) {
    val overlays = remember { OverlayState() }
    val toastInsets = remember { RcToastInsets() }
    CompositionLocalProvider(
        LocalAppServices provides model.services,
        LocalNavigator provides model.navigator,
        LocalStepUp provides model.services.stepUp,
        LocalRcOverlays provides overlays,
        LocalRcToasts provides overlays.toasts,
        LocalRcToastInsets provides toastInsets,
        LocalBoardStyle provides state.board,
        LocalRcHaptics provides haptics,
    ) {
        val navigator = model.navigator
        val window = LocalWindowInfo.current.containerDpSize
        val cover = state.cover(navigator.decided, navigator.showsGame)
        val isOpen = cover == null && navigator.gate == Gate.Open
        val hasRail = isOpen && window.isWide
        val hasTabs = isOpen && !window.isWide && navigator.current.route.chrome != RouteChrome.Immersive
        val asksConsent = asksConsent(state, navigator.current.route, isOpen)
        var cardHeight by remember { mutableStateOf(0.dp) }
        val navigationBar = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        // Above the bar at the bottom. The card does not measure itself any more once it has gone.
        val consentHeight = when {
            !asksConsent -> 0.dp
            hasTabs -> cardHeight
            else -> (cardHeight - navigationBar).coerceAtLeast(0.dp)
        }
        Box(
            Modifier
                .fillMaxSize()
                .background(RcTheme.colors.bg)
                .semantics { testTagsAsResourceId = true },
        ) {
            // Under a cover the screens keep their state, but nothing reads them out.
            Row(if (cover == null) Modifier.fillMaxSize() else Modifier.fillMaxSize().clearAndSetSemantics {}) {
                if (hasRail) AppRail(model, state)
                val beside = WindowInsets.safeDrawing.only(WindowInsetsSides.Start)
                Box(Modifier.weight(1f).fillMaxHeight().then(if (hasRail) Modifier.consumeWindowInsets(beside) else Modifier)) {
                    // Nobody knows yet whose screens these are.
                    if (navigator.decided) Screens(model, state, window, consentHeight)
                    BottomBars(model, state, hasTabs, asksConsent, window) { cardHeight = it }
                }
            }
            if (cover != null) SystemCover(cover, model, state)
            // Bars at the bottom reach the edge of the window by themselves.
            if (!hasTabs && toastInsets.bottom == 0.dp) ButtonsBackground()
            Toasts(
                overlays,
                lift = when {
                    !isOpen -> 0.dp
                    navigator.current.route.chrome == RouteChrome.Immersive -> toastInsets.bottom
                    else -> (if (hasTabs) RcSize.tabBar else 0.dp) + consentHeight
                },
                maxWidth = if (window.width >= TabletWidth) RcSize.toastMaxWidthTablet else RcSize.toastMaxWidth,
            )
        }
        RouteSheets(model, state)
        model.screens.layers.forEach { it() }
        Overlays(overlays)
        Messages(model, state, overlays)
    }
}

/** Landscape windows from here on: a tablet on its side, an unfolded phone. An upright tablet keeps the tab bar, as on the web. */
private val DpSize.isWide: Boolean get() = width >= 840.dp && width > height

private val TabletWidth = 600.dp

/** The question about analytics comes once, on Home and on nothing else (`11` section 13). */
private fun asksConsent(state: ShellState, route: AppRoute, isOpen: Boolean): Boolean =
    isOpen && state.asksAnalytics && route == AppRoute.Home

@Composable
private fun Screens(model: ShellViewModel, state: ShellState, window: DpSize, consentHeight: Dp) {
    val navigator = model.navigator
    // Signed out, the catalogue is open too, without a tab bar.
    val hasTabs = navigator.gate == Gate.Open && !window.isWide
    val bars = ShellBars(
        hasRail = navigator.gate == Gate.Open && window.isWide,
        bottom = { route -> (if (hasTabs) RcSize.tabBar else 0.dp) + (if (route == AppRoute.Home) consentHeight else 0.dp) },
        account = { AccountButton(state.user, navigator) },
        notices = { route -> NoticeArea(route, model, state) },
        saysOffline = rememberSaysOffline(state.isOffline),
    )
    ScreenStack(navigator, model.screens, bars)
}

@Composable
private fun BoxScope.BottomBars(
    model: ShellViewModel,
    state: ShellState,
    hasTabs: Boolean,
    asksConsent: Boolean,
    window: DpSize,
    onConsentHeight: (Dp) -> Unit,
) = Column(Modifier.align(Alignment.BottomCenter)) {
    val reduce = RcTheme.reduceMotion
    val density = LocalDensity.current
    AnimatedVisibility(
        visible = asksConsent,
        modifier = Modifier.onSizeChanged { size -> onConsentHeight(with(density) { size.height.toDp() }) },
        enter = fadeIn(RcMotion.fade.spec(reduce)),
        exit = fadeOut(RcMotion.fade.spec(reduce)),
    ) { ConsentCard(maxHeight = window.height / 2, atEdge = !hasTabs) }
    AnimatedVisibility(
        visible = hasTabs,
        enter = if (reduce) fadeIn(RcMotion.fade.spec(true)) else slideInVertically(RcMotion.sheet.spec(false)) { it },
        exit = if (reduce) fadeOut(RcMotion.fade.spec(true)) else slideOutVertically(RcMotion.sheet.spec(false)) { it },
    ) { RcTabBar(tabItems(state.trainDot), model.navigator.tab, model::selectTab) }
}

/** Behind the three buttons of the system, where a screen scrolls under them. Nothing for a phone with gestures. */
@Composable
private fun BoxScope.ButtonsBackground() = Spacer(
    Modifier
        .align(Alignment.BottomCenter)
        .fillMaxWidth()
        .windowInsetsBottomHeight(WindowInsets.tappableElement)
        .background(RcTheme.colors.bg.copy(alpha = 0.9f)),
)

/** @param lift what stands at the bottom of the window, above the navigation bar of the system */
@Composable
private fun BoxScope.Toasts(overlays: OverlayState, lift: Dp, maxWidth: Dp) = RcToastHost(
    overlays.toasts,
    Modifier
        .align(Alignment.BottomCenter)
        .navigationBarsPadding()
        .padding(bottom = lift)
        .consumeWindowInsets(PaddingValues(bottom = lift))
        .imePadding()
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
    maxWidth = maxWidth,
)

/** What comes in while the app runs: news for the person, and links that lead out of it. */
@Composable
private fun Messages(model: ShellViewModel, state: ShellState, overlays: OverlayState) {
    val navigator = model.navigator
    LaunchedEffect(model) {
        model.messages.collect { message ->
            // During a game nothing may lead away from it.
            val action = message.action?.takeIf { !navigator.showsGame }
            val kind = message.kind.look
            overlays.toast(
                RcToast(message.text, kind, action?.label, message.id, message.millis ?: kind.millis) { action?.let { navigator.push(it.route) } },
            )
        }
    }
    LaunchedEffect(state.user?.ref) {
        // What floats belongs to the person who has just left.
        if (state.user == null) overlays.clear()
    }
    val activity = LocalActivity.current
    LaunchedEffect(navigator, activity) {
        navigator.outsideLinks.collect { target ->
            if (activity?.openOutside(target) != true) {
                overlays.toast(RcToast("No app on this phone can open that link.", RcToastKind.Error))
            }
        }
    }
}

private val UserToast.Kind.look: RcToastKind
    get() = when (this) {
        UserToast.Kind.Info -> RcToastKind.Info
        UserToast.Kind.Success -> RcToastKind.Success
        UserToast.Kind.Achievement -> RcToastKind.Achievement
    }
