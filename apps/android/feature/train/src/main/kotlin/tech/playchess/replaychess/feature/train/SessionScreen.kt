package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.EmptySession
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.SessionKind
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetHeight
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** A training session from its link to its end. */
@Composable
internal fun SessionScreen(
    start: SessionStart,
    model: SessionViewModel = hiltViewModel<SessionViewModel, SessionViewModel.Factory> { it.create(start) },
) {
    val stage by model.stage.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    var showsThemes by rememberSaveable { mutableStateOf(false) }
    val play: suspend (String) -> Boolean = { theme ->
        model.change(NewSession.Puzzles(SessionSource.Picker, theme), "Puzzles are unavailable right now. Your Mistake Bank still works.") {
            overlays.toast(RcToast(it, RcToastKind.Error))
        }
    }
    when (val now = stage) {
        SessionStage.Choosing -> SessionPage("Choose a Theme") {
            ThemePicker(null, null) { theme -> val _ = play(theme) }
        }
        SessionStage.Loading -> SessionPage(model.title) { RunnerSkeleton() }
        is SessionStage.Problem -> SessionPage(model.title) { ProblemState(now.problem) }
        is SessionStage.Failed -> SessionPage(model.title) {
            val failure = now.failure
            RcLoadFailure(failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, onRetry = model::retry)
        }
        is SessionStage.Paywall -> GatePage(TrainPlace.Session, now.reason)
        is SessionStage.Empty -> SessionPage(now.session.header.title.ifBlank { model.title }) { EmptySessionState(now.session) }
        is SessionStage.Puzzles -> key(now.runner) { RunnerScreen(now.runner, model) { showsThemes = true } }
        is SessionStage.Openings -> key(now.runner) { OpeningsScreen(now.runner) }
        is SessionStage.Finished -> {
            SessionPage(model.title) { RunnerSkeleton() }
            LaunchedEffect(now.ref) { navigator.replace(AppRoute.SessionSummary(now.ref)) }
        }
    }
    // Here and not in the runner, because a choice replaces the runner.
    val puzzles = (stage as? SessionStage.Puzzles)?.runner
    if (showsThemes && puzzles != null) {
        val session = puzzles.state.collectAsStateWithLifecycle().value.session
        RcSheet({ showsThemes = false }, title = "Choose a Theme", height = RcSheetHeight.Ninety) {
            ThemePicker(session.themes, session.theme?.key) { if (play(it)) showsThemes = false }
        }
    }
}

/** The runner has no bar of the shell, so its other pages bring their own. */
@Composable
private fun SessionPage(title: String, content: @Composable ColumnScope.() -> Unit) {
    val navigator = LocalNavigator.current
    Column(Modifier.fillMaxSize().background(RcTheme.colors.bg).safeDrawingPadding()) {
        RcTopBar(title = title, leading = { RcBackButton("Train", navigator::pop) })
        TrainPage(content = content)
    }
}

/** Nothing to train right now (07 section 6.5). */
@Composable
private fun EmptySessionState(session: TrainSession) {
    val navigator = LocalNavigator.current
    val (title, message) = emptySessionWords(session.empty)
    RcEmptyState(
        title,
        message,
        art = if (session.empty == EmptySession.NothingMatches) null else RcArt.CaughtUp,
        icon = if (session.empty == EmptySession.NothingMatches) RcIcon.Filter else null,
        action = RcAction("Back to Train") { navigator.pop() },
        link = if (session.kind == SessionKind.Puzzles) null else RcAction("Open Mistake Bank") { navigator.replace(AppRoute.MistakeBank()) },
    )
}

internal fun emptySessionWords(reason: EmptySession?): Pair<String, String> = when (reason) {
    EmptySession.CapReached ->
        "Today’s Reviews Are Done" to "You reviewed today’s positions. The rest come back tomorrow, so each day stays short."
    EmptySession.NothingMatches ->
        "Nothing Matches These Filters" to "No position in your bank matches this filter. Clear a filter to see positions again."
    else -> "All Caught Up" to "Nothing is due right now. Your next positions come back on their schedule."
}

@Composable
private fun ProblemState(problem: SessionProblem) {
    val navigator = LocalNavigator.current
    RcEmptyState(
        problem.title,
        problem.message,
        icon = RcIcon.TimeLeft,
        action = if (problem.way == SessionProblem.Way.Bank) {
            RcAction("Open Mistake Bank") { navigator.replace(AppRoute.MistakeBank()) }
        } else {
            RcAction("Back to Train") { navigator.pop() }
        },
    )
}

@Composable
private fun RunnerSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcSkeleton(Modifier.size(160.dp, 20.dp))
        RcSkeleton(Modifier.size(220.dp, 10.dp))
        RcSkeleton(Modifier.widthIn(max = 420.dp).fillMaxWidth().aspectRatio(1f))
        RcSkeleton(Modifier.fillMaxWidth().height(72.dp))
    }
}
