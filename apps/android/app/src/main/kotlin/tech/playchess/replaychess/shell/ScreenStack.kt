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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import androidx.navigationevent.NavigationEvent
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.nav.LocalIsFirstScreen
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.core.data.route.isTabRoot
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.shell.LocalRcTopBar
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarState
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.Gate
import tech.playchess.replaychess.navigation.StackEntry

/**
 * Shows the top screen of the current stack. Every screen of every tab keeps its view models and saved state until it is
 * popped, because all of them go through the decorators, and only the reachable ones go to the display.
 */
@Composable
internal fun ScreenStack(navigator: AppNavigator, screens: ScreenRegistry, user: MeUser?, banner: @Composable () -> Unit) {
    val motion = rememberScreenMotion(RcTheme.reduceMotion)
    val decorated = rememberDecoratedNavEntries(
        backStack = navigator.allEntries,
        entryDecorators = listOf(
            rememberSaveableStateHolderNavEntryDecorator(),
            rememberViewModelStoreNavEntryDecorator(),
        ),
        entryProvider = { entry ->
            NavEntry(entry, contentKey = entry.id, metadata = motion.of(entry)) {
                ScreenFrame(entry, navigator, screens, user, banner)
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

/** The bars around one screen, by the kind of the route and its place on the stack. */
@Composable
private fun ScreenFrame(
    entry: StackEntry,
    navigator: AppNavigator,
    screens: ScreenRegistry,
    user: MeUser?,
    banner: @Composable () -> Unit,
) {
    val route = entry.route
    val content = remember(screens, route) { screens.contentFor(route) }
    val body: @Composable () -> Unit = {
        if (content != null) content(route) else MissingScreen(route)
    }
    val background = Modifier.fillMaxSize().background(RcTheme.colors.bg)
    if (route.chrome == RouteChrome.Immersive) {
        CompositionLocalProvider(LocalIsFirstScreen provides (navigator.below(entry) == null)) { Box(background) { body() } }
        return
    }
    val bar = remember { RcTopBarState() }
    // Fixed for the life of the screen, or the label would change while the screen slides away.
    val below = remember { navigator.below(entry) }
    CompositionLocalProvider(LocalRcTopBar provides bar) {
        Column(background) {
            AppTopBar(
                bar = bar,
                backTo = below?.route?.label,
                user = user,
                onBack = navigator::pop,
                onAvatar = { navigator.present(AppRoute.AccountMenu) },
            )
            banner()
            val navigationBar = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
            // Signed out, the catalogue is open too, without a tab bar.
            val tabs = if (navigator.gate == Gate.Open) TabBarHeight else 0.dp
            val bottom = PaddingValues(bottom = tabs + navigationBar)
            // What the bars already keep free counts as used, so `imePadding` and the like add nothing twice.
            Box(
                Modifier
                    .fillMaxSize()
                    .consumeWindowInsets(WindowInsets.statusBars)
                    .padding(bottom)
                    .consumeWindowInsets(bottom),
            ) { body() }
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

    val push: SceneTransition = if (reduce) {
        fade
    } else {
        { slideInHorizontally(move) { it / SHIFT } + fadeIn(alpha) togetherWith fadeOut(alpha) }
    }

    val pop: SceneTransition = if (reduce) {
        fade
    } else {
        { fadeIn(alpha) togetherWith slideOutHorizontally(move) { it / SHIFT } + fadeOut(alpha) }
    }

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
