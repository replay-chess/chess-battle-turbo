package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The member's opening lines that are due (07 section 7.10). */
@Composable
internal fun OpeningsScreen(runner: OpeningsRunner) {
    val state by runner.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val colors = RcTheme.colors
    val scope = rememberCoroutineScope()
    LaunchedEffect(runner) { runner.news.collect { overlays.say(it, "line") } }
    val end: (EndReason) -> Unit = { reason ->
        scope.launch {
            when (val exit = runner.end(reason)) {
                is RunnerExit.Summary -> navigator.replace(AppRoute.SessionSummary(state.session.ref, exit.graded))
                RunnerExit.Leave -> navigator.pop()
                RunnerExit.Offline -> if (reason == EndReason.User) navigator.pop() else overlays.sayOffline()
                null -> Unit
            }
        }
    }
    val run = state.run
    TrainerLayout(
        topBar = { RcTopBar(title = state.title, leading = { RcBackButton("Train", navigator::pop) }) },
        status = {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                val color = when {
                    run?.isComplete == true -> colors.good
                    run?.wrong != null -> colors.bad
                    else -> colors.text
                }
                TrainerStatus(state.status, color)
                state.item?.sourceLabel?.takeIf { run != null && it.isNotBlank() }?.let { TrainerSource(it) }
            }
        },
        stage = { modifier ->
            if (run != null) {
                val board = remember(run, state.jumps) { TrainerBoard.of(run, state.jumps) }
                RcBoard(board, modifier.testTag("trainer-board"), label = "${run.line.name}. You play ${run.line.side.label}.") {
                    if (it is BoardEvent.Move) runner.play(it.move)
                }
            } else {
                RcBoardPicture(BoardModel(INITIAL_FEN, isDimmed = true), "The lines are done", modifier.alpha(RESTING), BoardLook.Live)
            }
        },
        line = run?.let {
            {
                FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
                    RcText("You play ${it.line.side.label}", RcTextRole.Ui, color = colors.textSoft)
                    RcText(it.progress, RcTextRole.Rating, color = colors.textSoft)
                }
            }
        },
        sheetKey = state.index,
        asksForGrade = run?.isComplete == true,
        sheet = { room ->
            if (run == null) {
                DoneBlock(
                    "Session done · ${state.graded} of ${state.session.items.size} graded. Next reviews are scheduled.",
                    isSaving = state.hasUnsent,
                    isShort = room.isShort,
                )
            } else {
                val score = run.score
                val grades: @Composable () -> Unit = {
                    if (score != null) {
                        GradeBar(
                            state.item?.preview,
                            Grade.entries[score.suggested.ordinal],
                            score.note,
                            columns = if (room.isWide) 4 else 2,
                            enabled = !state.isGrading,
                            onGrade = runner::answer,
                        )
                    }
                }
                if (room.gradesFirst) grades()
                RcText(run.line.name, RcTextRole.CardSerif, color = colors.text)
                run.notice?.let { CoachNote(it, if (run.wrong != null) RcTone.Bad else RcTone.Neutral) }
                if (!room.gradesFirst) grades()
                if (score == null && run.idea.isNotEmpty() && run.notice == null) {
                    RcText(run.idea, RcTextRole.Body, color = colors.textSoft)
                }
            }
        },
        bar = {
            if (run == null) {
                DoneBar(state.isEnding) { end(EndReason.Done) }
            } else {
                TrainerBar {
                    if (run.isComplete) {
                        BarHint("Grade it above to get the next line")
                    } else {
                        ButtonRow(
                            { modifier ->
                                RcButton(
                                    if (run.isShown) "Move Shown" else "Show Move",
                                    runner::showMove,
                                    modifier.testTag("trainer-hint"),
                                    RcButtonVariant.Secondary,
                                    RcButtonSize.Large,
                                    icon = RcIcon.Hint,
                                    enabled = !run.isShown && run.isPlayersTurn,
                                )
                            },
                            { modifier ->
                                RcButton(
                                    "End Session",
                                    { end(EndReason.User) },
                                    modifier,
                                    RcButtonVariant.Secondary,
                                    RcButtonSize.Large,
                                    loading = state.isEnding,
                                )
                            },
                        )
                    }
                }
            }
        },
    )
}
