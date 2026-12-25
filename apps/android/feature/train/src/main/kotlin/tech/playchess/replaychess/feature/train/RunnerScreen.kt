package tech.playchess.replaychess.feature.train

import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.train.CoachTone
import tech.playchess.replaychess.core.chess.train.ExercisePhase
import tech.playchess.replaychess.core.chess.train.ExerciseView
import tech.playchess.replaychess.core.chess.train.TrainGrade
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.ItemContext
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.TrainItem
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.route.ReviewTab
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** One item at a time: the position, a hint, the solution, the grade (07 section 7). */
@Composable
internal fun RunnerScreen(runner: Runner, session: SessionViewModel, onChooseTheme: () -> Unit) {
    val state by runner.state.collectAsStateWithLifecycle()
    val starter by session.starter.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val me = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value.me
    val scope = rememberCoroutineScope()
    var showsMenu by remember { mutableStateOf(false) }
    LaunchedEffect(runner) { runner.news.collect { overlays.say(it, "position") } }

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
    val openCoach: () -> Unit = {
        val context = state.item?.context
        if (context != null) navigator.push(AppRoute.Review(context.gameRef, context.gamePly, tab = ReviewTab.Coach, source = "bank"))
    }
    val startAgain: () -> Unit = {
        scope.launch {
            session.change(NewSession.Practice(state.session.ref), "Couldn’t start a practice session. Try again.") {
                overlays.toast(RcToast(it, RcToastKind.Error))
            }
        }
    }
    TrainerLayout(
        topBar = {
            RcTopBar(
                title = state.title,
                leading = { RcBackButton("Train", navigator::pop) },
                trailing = {
                    if (state.isPuzzles) RcIconButton(RcIcon.Themes, "Choose a theme", loading = starter.isBusy, onClick = onChooseTheme)
                },
            )
        },
        status = { RunnerStatus(state) },
        stage = { modifier -> RunnerBoard(state, runner, modifier) },
        line = state.item?.context?.let { context -> { GameLine(context, state.run.prepared?.side ?: Side.WHITE) } },
        sheetKey = state.run.index to state.isDone,
        sheet = { room ->
            if (state.isDone) {
                DoneBlock(
                    state.doneText,
                    isSaving = state.hasUnsent,
                    isShort = room.isShort,
                    note = if (state.ranDry) "No more puzzles right now." else null,
                    isRestarting = starter.isBusy,
                    onAgain = startAgain.takeIf { state.graded > 0 && !state.isPractice },
                )
            } else {
                RunnerSheet(state, room) { grade -> scope.launch { runner.grade(grade) } }
            }
        },
        bar = when {
            state.isDone -> ({ DoneBar(state.isEnding) { end(EndReason.Done) } })
            state.view != null -> ({ RunnerBar(state, runner) { showsMenu = true } })
            else -> null
        },
    )
    if (showsMenu) {
        RcSheet({ showsMenu = false }, title = "Options") {
            Column(Modifier.testTag("runner-menu")) {
                val isShowing = state.isGraded || state.phase == ExercisePhase.SOLUTION
                MenuRow("Show Solution", RcIcon.ShowSolution, enabled = !isShowing) {
                    showsMenu = false
                    runner.showSolution()
                }
                MenuRow("Skip for Today", RcIcon.StepForward) {
                    showsMenu = false
                    runner.skip()
                }
                val context = state.item?.context
                if (context != null) {
                    MenuRow("See It in Your Game", RcIcon.TabReview) {
                        showsMenu = false
                        navigator.push(context.review)
                    }
                    if (me?.flags?.get("coach") == true) {
                        MenuRow("Analyse With the Coach", RcIcon.AskCoach) {
                            showsMenu = false
                            if (state.isGraded) {
                                openCoach()
                            } else {
                                overlays.dialog(
                                    RcDialog(
                                        "Analyse With the Coach?",
                                        "This shows the answer. Continue?",
                                        "Continue",
                                        {
                                            runner.showSolution()
                                            openCoach()
                                        },
                                    ),
                                )
                            }
                        }
                    }
                }
                state.item?.report?.let { target ->
                    MenuRow("Report a Problem", RcIcon.Report) {
                        showsMenu = false
                        navigator.present(AppRoute.Report(target))
                    }
                }
                MenuRow("End Session", RcIcon.Stop, last = true) {
                    showsMenu = false
                    end(EndReason.User)
                }
            }
        }
    }
}

@Composable
private fun MenuRow(title: String, icon: RcIcon, enabled: Boolean = true, last: Boolean = false, onClick: () -> Unit) =
    RcSettingsRow(title, onClick, icon = icon, chevron = false, enabled = enabled, last = last)

private val ItemContext.review: AppRoute get() = AppRoute.Review(gameRef, gamePly, source = "bank")

private val TrainItem.report: ReportTarget?
    get() {
        val card = cardRef
        val puzzle = puzzleId
        return when {
            card?.startsWith("m_") == true -> ReportTarget.Mistake(card, fen)
            puzzle != null -> ReportTarget.Puzzle(puzzle, fen)
            else -> null
        }
    }

internal fun RcOverlays.sayOffline() = toast(RcToast("Needs a connection. Your answers are safe on this device.", RcToastKind.Warning))

/** [what]: "position" or "line". */
internal fun RcOverlays.say(news: RunnerNews, what: String) = toast(
    when (news) {
        is RunnerNews.ComesBack -> RcToast(news.text)
        is RunnerNews.Reached -> RcToast(news.text, RcToastKind.Achievement)
        RunnerNews.SkippedBroken -> RcToast("Skipped a $what we couldn’t load.", RcToastKind.Warning)
        RunnerNews.NotSkipped -> RcToast("Couldn’t skip that position. It stays due.", RcToastKind.Error)
        RunnerNews.NotSaved -> RcToast("Couldn’t save your answer. Try again.", RcToastKind.Error)
    },
)

// Above the board

@Composable
private fun RunnerStatus(state: RunnerState) {
    val colors = RcTheme.colors
    val run = state.run.state
    val color = when {
        state.phase == ExercisePhase.WRONG -> colors.bad
        state.isGraded && run?.shown == false -> colors.good
        else -> colors.text
    }
    val item = state.item
    val source = item?.let { "${it.theme.label} · ${it.sourceLabel}" }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
        val streak: @Composable () -> Unit = {
            RcText(
                state.streakLine,
                RcTextRole.Rating,
                Modifier.testTag("trainer-streak"),
                color = if (state.isStreakReset) colors.bad else colors.textSoft,
            )
        }
        when {
            state.isDone -> TrainerStatus(state.status, color)
            isLargeText -> {
                TrainerStatus(state.status, color)
                source?.let { TrainerSource(it) }
                streak()
            }
            else -> {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                    TrainerStatus(state.status, color, Modifier.weight(1f))
                    streak()
                }
                source?.let { TrainerSource(it) }
            }
        }
    }
}

// The board

@Composable
private fun RunnerBoard(state: RunnerState, runner: Runner, modifier: Modifier) {
    val item = state.item
    val view = state.view
    when {
        item != null && view != null -> {
            val board = remember(view, item.orient, state.jumps) { TrainerBoard.of(view, item.orient, state.jumps) }
            // The position, never the answer.
            val label = "${item.theme.label}. You play ${state.run.prepared?.side?.label.orEmpty()}."
            RcBoard(board, modifier.testTag("trainer-board"), label = label) { if (it is BoardEvent.Move) runner.play(it.move) }
        }
        state.waitsForMore -> Box(modifier.background(RcTheme.colors.fill), contentAlignment = Alignment.Center) { RcSpinner(size = 24.dp) }
        else -> {
            val last = state.run.items.lastOrNull()?.let(state::itemOf) ?: return Box(modifier)
            RcBoardPicture(
                BoardModel(last.fen, last.orient, isDimmed = true),
                "The last position of this session",
                modifier.alpha(RESTING),
                BoardLook.Live,
            )
        }
    }
}

@Composable
private fun GameLine(context: ItemContext, side: Side) {
    val navigator = LocalNavigator.current
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        RcText("You play ${side.label}", RcTextRole.Ui, color = RcTheme.colors.textSoft)
        RcButton("See It in Your Game", { navigator.push(context.review) }, variant = RcButtonVariant.Text, size = RcButtonSize.Small)
    }
}

// Under the board

@Composable
private fun ColumnScope.RunnerSheet(state: RunnerState, room: TrainerRoom, onGrade: (Grade) -> Unit) {
    val view = state.view ?: return
    val item = state.item ?: return
    val grades: @Composable () -> Unit = {
        GradeBar(
            item.preview,
            Grade.entries[(view.suggested ?: TrainGrade.GOOD).ordinal],
            view.gradeNote.orEmpty(),
            columns = if (room.isWide) 4 else 2,
            enabled = !state.isGrading,
            onGrade = onGrade,
        )
    }
    if (room.isShort && state.isGraded) grades()
    RunnerCoach(view)
    view.hintNote?.let { RcText(it, RcTextRole.Tag, color = RcTheme.colors.warn) }
    when {
        !state.isGraded -> if (!state.isPuzzles) FromYourGame(item, hasTried = state.run.state?.hasTried == true, room)
        !room.isShort -> grades()
    }
}

@Composable
private fun RunnerCoach(view: ExerciseView) {
    val coach = view.coach ?: return
    Crossfade(coach, label = "coach") { line ->
        CoachNote(
            line.text,
            when (line.tone) {
                CoachTone.IDLE -> RcTone.Neutral
                CoachTone.GOOD -> RcTone.Good
                CoachTone.BAD -> RcTone.Bad
            },
            line.isVerified,
        )
    }
}

@Composable
private fun FromYourGame(item: TrainItem, hasTried: Boolean, room: TrainerRoom) {
    val colors = RcTheme.colors
    item.context?.let { context ->
        RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s6) {
            RcOverline("From your game")
            RcText(context.gameLabel, RcTextRole.UiStrong, color = colors.text)
            val grade = TrainText.grade(context.judgement)
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
                RcGradeBadge(grade, description = null)
                RcText("You played ${context.playedSan} · ${grade.label}", RcTextRole.Ui, color = colors.text)
            }
            RcText(if (hasTried) context.costText else "Best move hidden until you try.", RcTextRole.Ui, color = colors.textSoft)
        }
    }
    val preview = item.preview
    if (preview != null && !room.isShort) {
        RcText(
            "Solved first try: back in ${preview.good.label.replace("< ", "under ")}. Missed: back in under 10 minutes.",
            RcTextRole.Caption,
            color = colors.textSoft,
        )
    }
}

// The bar

@Composable
private fun RunnerBar(state: RunnerState, runner: Runner, onMenu: () -> Unit) = TrainerBar {
    val view = state.view ?: return@TrainerBar
    when (state.phase) {
        ExercisePhase.GRADED -> BarHint("Grade it above to get the next ${if (state.isPuzzles) "puzzle" else "position"}")
        ExercisePhase.WRONG -> ButtonRow(
            { modifier ->
                RcButton("Try Again", runner::tryAgain, modifier.testTag("trainer-try-again"), size = RcButtonSize.Large, icon = RcIcon.Undo)
            },
            { modifier ->
                RcButton("Solution", runner::showSolution, modifier, RcButtonVariant.Secondary, RcButtonSize.Large)
            },
        )
        else -> Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RcButton(
                view.hintLabel,
                runner::hint,
                Modifier.weight(1f).testTag("trainer-hint"),
                RcButtonVariant.Secondary,
                RcButtonSize.Large,
                icon = RcIcon.Hint,
                enabled = view.canHint,
            )
            RcIconButton(
                RcIcon.More,
                "More: solution, skip, end session",
                Modifier.testTag("trainer-more"),
                RcIconButtonVariant.Outline,
                onClick = onMenu,
            )
        }
    }
}
