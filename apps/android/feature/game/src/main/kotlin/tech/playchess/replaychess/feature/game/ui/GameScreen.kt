package tech.playchess.replaychess.feature.game.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import tech.playchess.replaychess.core.board.RcBoardWarmUp
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.isTabRoot
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.model.GameExit
import tech.playchess.replaychess.feature.game.model.GameViewModel
import tech.playchess.replaychess.feature.game.model.GameViewModel.Phase

/** `/game/{ref}`: finds the game, then shows it. */
@Composable
internal fun GameScreen(ref: String) {
    val model = hiltViewModel<GameViewModel, GameViewModel.Factory> { it.create(ref) }
    val navigator = LocalNavigator.current
    val back = navigator::pop
    when (val phase = model.phase) {
        Phase.Loading -> GameLoading(back)
        is Phase.Open -> {
            val stage = phase.stage
            // Split screen, a dialog or a look at the app switcher do not stop a game: the app is still in sight.
            LifecycleStartEffect(stage) {
                stage.setInSight(true)
                onStopOrDispose { stage.setInSight(false) }
            }
            LaunchedEffect(stage.exit) {
                val exit = stage.exit ?: return@LaunchedEffect
                stage.exitTaken()
                when (exit) {
                    is GameExit.Game -> navigator.replace(AppRoute.Game(exit.ref))
                    is GameExit.Route -> navigator.leaveFor(exit.route)
                    is GameExit.Paywall -> navigator.showPaywall(exit.reason)
                }
            }
            GameStageView(stage)
        }
        Phase.Missing -> GameProblem(back) {
            RcEmptyState(
                "Game not found",
                "This game doesn’t exist or is no longer available.",
                icon = RcIcon.Info,
                action = RcAction("Back to Play") { navigator.leaveFor(AppRoute.Play()) },
            )
        }
        Phase.Gone -> GameProblem(back) {
            RcEmptyState(
                "This game is over",
                "It was only on this phone, and finished games are not kept there.",
                icon = RcIcon.Info,
                action = RcAction("New Game") { navigator.leaveFor(AppRoute.Play(PlaySetup(tab = PlayTab.Bot))) },
            )
        }
        is Phase.NeedsMembership -> GameProblem(back) {
            RcEmptyState(
                "Members can open this game",
                "Online games, watching and saved games are part of the membership.",
                icon = RcIcon.Info,
                action = RcAction("See Membership") { navigator.showPaywall(phase.reason) },
                link = RcAction("Back to Play") { navigator.leaveFor(AppRoute.Play()) },
            )
        }
        is Phase.Failed -> GameProblem(back) {
            val retry = RcAction("Try Again", icon = RcIcon.Retry, loading = model.isLoading, onClick = model::load)
            if (phase.error.isConnectionProblem) {
                RcErrorState(
                    "You’re offline",
                    "This game is on our server. It opens as soon as you’re back online.",
                    art = RcArt.Offline,
                    icon = RcIcon.Offline,
                    action = retry,
                )
            } else {
                RcErrorState("Couldn’t load this game", "Something went wrong on our side.", action = retry)
            }
        }
    }
}

/** Closes the game and opens [route] in its place. The hubs are tabs: the game must not stay open below them. */
internal fun Navigator.leaveFor(route: AppRoute) {
    if (!route.isTabRoot) return replace(route)
    pop()
    push(route)
}

/** What the status bar, a cutout and a navigation bar at the side cover. The bars at the bottom keep their own distance. */
@Composable
internal fun Modifier.gameInsets(): Modifier =
    windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))

/** The place of the game while it loads: nothing jumps when the pieces come. */
@Composable
private fun GameLoading(back: () -> Unit) {
    Column(Modifier.fillMaxSize().gameInsets().semantics { contentDescription = GameCopy.Zone.LOADING }) {
        RcTopBar(leading = { RcBackButton(null, back) })
        BoxWithConstraints(Modifier.fillMaxSize(), Alignment.TopCenter) {
            val layout = StageLayout(maxWidth, maxHeight)
            val side = layout.board(zone = StageLayout.MESSAGE)
            Column(Modifier.widthIn(max = RcSize.maxBoardPlay), horizontalAlignment = Alignment.CenterHorizontally) {
                RcPlayerBarSkeleton(compact = layout.isCompact)
                RcSkeletonBoard(Modifier.size(side))
                RcBoardWarmUp(side)
                RcPlayerBarSkeleton(compact = layout.isCompact)
                RcSpinner(Modifier.padding(top = RcSpacing.s24))
            }
        }
    }
}

@Composable
private fun GameProblem(back: () -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().gameInsets()) {
        RcTopBar(leading = { RcBackButton(null, back) })
        Box(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(vertical = RcSpacing.s40),
            Alignment.TopCenter,
        ) { content() }
    }
}
