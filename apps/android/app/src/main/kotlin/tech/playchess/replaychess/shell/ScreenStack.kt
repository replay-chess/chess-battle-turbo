package tech.playchess.replaychess.shell

import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import androidx.navigationevent.NavigationEvent
import tech.playchess.replaychess.core.data.nav.LocalIsFirstScreen
import tech.playchess.replaychess.core.data.nav.LocalTabReselects
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.core.data.route.isTabRoot
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.data.route.tab
import tech.playchess.replaychess.core.designsystem.component.LocalOfflineIsSaid
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.shell.LocalRcTopBar
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarState
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.StackEntry
import tech.playchess.replaychess.shell.cover.NotFoundScreen

/**
 * Shows the top screen of the current stack. Every screen of every tab keeps its view models and saved state until it is
 * popped, because all of them go through the decorators, and only the reachable ones go to the display.
 */
@Composable
internal fun ScreenStack(navigator: AppNavigator, screens: ScreenRegistry, bars: ShellBars) {
    val motion = rememberScreenMotion(RcTheme.reduceMotion)
    // An entry is made once and keeps what it was given, so it gets the bars of now through a state.
    val latestBars by rememberUpdatedState(bars)
    val decorated = rememberDecoratedNavEntries(
        backStack = navigator.allEntries,
        entryDecorators = listOf(
            rememberSaveableStateHolderNavEntryDecorator(),
            rememberViewModelStoreNavEntryDecorator(),
        ),
        entryProvider = { entry ->
            NavEntry(entry, contentKey = entry.id, metadata = motion.of(entry)) {
                ScreenFrame(entry, navigator, screens, latestBars)
            }
        },
    )
    val visible = navigator.visibleStack.map { it.id }
    val byId = decorated.associateBy { it.contentKey }
    NavDisplay(
        entries = visible.mapNotNull(byId::get),
        modifier = Modifier.fillMaxSize(),
        transitionSpec = motion.push,
        popTransitionSpec = motion.pop,
        predictivePopTransitionSpec = motion.predictivePop,
        onBack = navigator::pop,
    )
}

/** What the shell draws around the screens, and the room it takes from them. */
@Stable
internal class ShellBars(
    /** The rail is at the side: it has the logo, the account and the settings. */
    val hasRail: Boolean,
    /** What stands at the bottom of a screen, without the navigation bar of the system. */
    val bottom: (AppRoute) -> Dp,
    /** At the right of the bar of a tab's first screen. */
    val account: @Composable () -> Unit,
    /** Between the top bar and the screen. */
    val notices: @Composable (route: AppRoute) -> Unit,
    /** [notices] has the offline chip, on the first screens of the tabs. */
    val saysOffline: Boolean,
)

/** The bars around one screen, by the kind of the route and its place on the stack. */
@Composable
private fun ScreenFrame(entry: StackEntry, navigator: AppNavigator, screens: ScreenRegistry, bars: ShellBars) {
    val route = entry.route
    val content = remember(screens, route) { screens.contentFor(route) }
    val body: @Composable () -> Unit = {
        when {
            content != null -> content(route)
            route is AppRoute.NotFound -> NotFoundScreen(route.path, navigator)
            else -> MissingScreen(route, navigator)
        }
    }
    val background = Modifier.fillMaxSize().background(RcTheme.colors.bg)
    if (route.chrome == RouteChrome.Immersive) {
        // Once: on its way out it is on no stack any more.
        val isFirst = remember { navigator.below(entry) == null }
        CompositionLocalProvider(LocalIsFirstScreen provides isFirst) { Box(background) { body() } }
        return
    }
    val bar = remember { RcTopBarState() }
    // Fixed for the life of the screen, or the label would change while the screen slides away.
    val below = remember { navigator.below(entry) }
    // The rail has what this bar has, so the first screen of a tab only needs it for its own buttons.
    val hasBar = below != null || !bars.hasRail || bar.actions != null || bar.title != null
    CompositionLocalProvider(LocalRcTopBar provides bar, LocalTabReselects provides navigator.reselects(route.tab)) {
        // A camera or the navigation bar can be at the side of a phone that lies down.
        Column(background.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))) {
            if (hasBar) {
                AppTopBar(
                    bar,
                    backTo = below?.route?.label,
                    onBack = navigator::pop,
                    besideRail = if (bars.hasRail) (route.tab ?: AppTab.Home).title else null,
                    account = bars.account,
                )
            } else {
                Spacer(Modifier.windowInsetsTopHeight(WindowInsets.statusBars))
            }
            bars.notices(route)
            val navigationBar = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
            val bottom = PaddingValues(bottom = bars.bottom(route) + navigationBar)
            // What the bars already keep free counts as used, so `imePadding` and the like add nothing twice.
            Box(
                Modifier
                    .fillMaxSize()
                    .consumeWindowInsets(WindowInsets.statusBars)
                    .padding(bottom)
                    .consumeWindowInsets(bottom),
            ) { CompositionLocalProvider(LocalOfflineIsSaid provides (bars.saysOffline && route.isTabRoot)) { body() } }
        }
    }
}

private typealias SceneTransition = AnimatedContentTransitionScope<Scene<StackEntry>>.() -> ContentTransform

private typealias PredictiveTransition =
    AnimatedContentTransitionScope<Scene<StackEntry>>.(@NavigationEvent.SwipeEdge Int) -> ContentTransform

/** How screens come and go. With reduced motion everything is a short fade (ruling R14). */
private class ScreenMotion(reduce: Boolean) {
    private val alpha = RcMotion.fade.spec<Float>(reduce)
    private val move = RcMotion.sheet.spec<IntOffset>(reduce)
    private val fade: SceneTransition = { fadeIn(alpha) togetherWith fadeOut(alpha) }

    /** A screen that opens over the one that is shown comes from the side. Another tab only fades in. */
    val push: SceneTransition = if (reduce) {
        fade
    } else {
        {
            if (targetState.isOver(initialState)) {
                slideInHorizontally(move) { it / SHIFT } + fadeIn(alpha) togetherWith fadeOut(alpha)
            } else {
                fade()
            }
        }
    }

    val pop: SceneTransition = if (reduce) {
        fade
    } else {
        {
            if (initialState.isOver(targetState)) {
                fadeIn(alpha) togetherWith slideOutHorizontally(move) { it / SHIFT } + fadeOut(alpha)
            } else {
                fade()
            }
        }
    }

    private fun Scene<StackEntry>.isOver(other: Scene<StackEntry>): Boolean =
        previousEntries.lastOrNull()?.contentKey == other.entries.lastOrNull()?.contentKey

    /**
     * The screen follows the finger: it shrinks and moves away from the edge that was swiped. It stays solid until the end of
     * the swipe, or its text would show through the text of the screen below.
     */
    val predictivePop: PredictiveTransition = if (reduce) {
        { fade() }
    } else {
        { edge ->
            val side = if (edge == NavigationEvent.EDGE_RIGHT) -1 else 1
            val shrink = scaleOut(RcMotion.sheet.spec(false), targetScale = PREDICTIVE_SCALE)
            EnterTransition.None togetherWith shrink + slideOutHorizontally(move) { side * it / SHIFT } +
                fadeOut(RcMotion.fade.copy(delayMillis = 200, durationMillis = 40).spec(false))
        }
    }

    private val fromBelow: Map<String, Any> = NavDisplay.transitionSpec {
        slideInVertically(move) { it } togetherWith ExitTransition.KeepUntilTransitionsFinished
    } + NavDisplay.popTransitionSpec {
        EnterTransition.None togetherWith slideOutVertically(move) { it }
    }

    private val tabChange: Map<String, Any> = NavDisplay.transitionSpec { fadeIn(alpha) togetherWith fadeOut(alpha) } +
        NavDisplay.popTransitionSpec { fadeIn(alpha) togetherWith fadeOut(alpha) }

    private val presentedMetadata = if (reduce) emptyMap() else fromBelow

    fun of(entry: StackEntry): Map<String, Any> = when {
        entry.presented -> presentedMetadata
        entry.route.isTabRoot -> tabChange
        else -> emptyMap()
    }

    private companion object {
        /** A pushed screen moves by a tenth of the width; the fade does the rest. */
        const val SHIFT = 10
        const val PREDICTIVE_SCALE = 0.92f
    }
}

@Composable
private fun rememberScreenMotion(reduce: Boolean): ScreenMotion = remember(reduce) { ScreenMotion(reduce) }
