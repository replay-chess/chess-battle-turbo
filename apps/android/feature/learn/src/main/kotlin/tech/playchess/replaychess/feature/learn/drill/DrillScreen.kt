package tech.playchess.replaychess.feature.learn.drill

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.RcMoveField
import tech.playchess.replaychess.core.board.game.rememberScreenReader
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.DrillRun
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.HINT_BLUE
import tech.playchess.replaychess.feature.learn.support.ImmersivePage
import tech.playchess.replaychess.feature.learn.support.LearnActions
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnWindow
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.StageSkeleton
import tech.playchess.replaychess.feature.learn.support.Visitor
import tech.playchess.replaychess.feature.learn.support.checkedKing
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.stageWidth

/** The opening page below a drill, so that "Study the Ideas" goes back to it instead of opening it twice. */
internal object DrillOrigin {
    var opening: String? = null
}

/** What can be done in a drill. */
internal class DrillActions(
    val back: () -> Unit = {},
    val refresh: () -> Unit = {},
    val play: (String) -> Unit = {},
    val showMove: () -> Unit = {},
    val restart: () -> Unit = {},
    val save: () -> Unit = {},
    val study: () -> Unit = {},
    val join: () -> Unit = {},
    val openOpenings: () -> Unit = {},
)

@Composable
internal fun DrillScreen(slug: String) {
    val model = hiltViewModel<DrillViewModel, DrillViewModel.Factory> { it.create(slug) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    DrillPage(
        state,
        DrillActions(
            back = navigator::pop,
            refresh = model::refresh,
            play = model::play,
            showMove = model::showMove,
            restart = model::restart,
            save = model::save,
            study = { if (DrillOrigin.opening == slug) navigator.pop() else navigator.replace(AppRoute.Opening(slug)) },
            join = {
                val visitor = (state.save as? DrillState.Save.NeedsMembership)?.visitor
                if (visitor == Visitor.Out) {
                    // The app comes back here after the sign-in, and then without the page of the opening below.
                    DrillOrigin.opening = null
                    navigator.push(AppRoute.SignIn(returnTo = AppRoute.OpeningDrill(slug).webPath))
                } else {
                    navigator.showPaywall(state.viewer.paywall)
                }
            },
            openOpenings = { navigator.replace(AppRoute.Learn(LearnSection.Openings())) },
        ),
    )
}

/** LN11: an opening line from memory. */
@Composable
internal fun DrillPage(state: DrillState, actions: DrillActions) {
    val run = state.run
    ImmersivePage(
        state.title,
        actions.back,
        bottom = { window -> if (run != null && !window.isWide(WIDE)) LearnActions(insets = true) { Buttons(state, run, actions) } },
    ) { window ->
        LearnColumn(insets = run == null || window.isWide(WIDE)) {
            val page = state.page
            when {
                run != null && window.isWide(WIDE) -> Centred(1_080.dp) {
                    Row(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s32)) {
                        val board = window.stageWidth(beside = 180.dp)
                        Stage(run, board, margin = 0.dp, actions, Modifier.width(board))
                        Column(Modifier.weight(1f).padding(top = RcSize.playerBar), Arrangement.spacedBy(RcSpacing.s20)) {
                            Words(state, run, actions)
                            Buttons(state, run, actions)
                        }
                    }
                }
                run != null -> {
                    Stage(run, window.phoneBoard(), RcSpacing.screenMargin, actions)
                    Words(state, run, actions, Modifier.padding(RcSpacing.screenMargin))
                }
                state.isTooShort -> RcEmptyState(
                    "This Line Is Too Short to Drill",
                    "Step through it instead, and drill one that goes on from here.",
                    art = RcArt.EntryOpenings,
                    action = RcAction("Study the Ideas", onClick = actions.study),
                )
                page.isMissing -> RcEmptyState(
                    "We Couldn’t Find That Opening",
                    "It may have moved. Search the catalogue by name, ECO code or moves.",
                    art = RcArt.Error404,
                    action = RcAction("Browse Openings", onClick = actions.openOpenings),
                )
                page.error != null -> LoadFailure(
                    page.error,
                    "The Drill Didn’t Load",
                    "Something went wrong on our side. Try again in a moment.",
                    actions.refresh,
                    page.isRefreshing,
                )
                else -> DrillSkeleton(window)
            }
        }
    }
}

/** On a short phone the board leaves room for the words. */
private fun LearnWindow.phoneBoard(): Dp =
    if (hasLargeText) width else minOf(width, height - 190.dp).coerceAtLeast(RcSize.minBoard)

@Composable
private fun Stage(run: DrillRun, board: Dp, margin: Dp, actions: DrillActions, modifier: Modifier = Modifier) {
    val side = run.line.side
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Bar(side.opposite.label, "replies automatically", null, margin)
        RcBoard(boardOf(run), Modifier.width(board), label = "Board. You are ${side.label}.") { event ->
            if (event is BoardEvent.Move) actions.play(event.move.uci)
        }
        Bar("You", side.label, "Move ${run.ply} of ${run.line.steps.size}", margin)
        if (rememberScreenReader() && run.isPlayersTurn) {
            RcMoveField(run.fen, { actions.play(it.uci) }, Modifier.padding(horizontal = RcSpacing.screenMargin))
        }
    }
}

@Composable
private fun boardOf(run: DrillRun): BoardModel = remember(run) {
    val wrong = run.wrong
    val fen = wrong?.fen ?: run.fen
    BoardModel(
        fen,
        run.line.side,
        lastMove = if (wrong != null) UciMove(wrong.from, wrong.to) else run.lastMove?.let { UciMove(it.first, it.second) },
        check = checkedKing(fen),
        arrows = listOfNotNull(run.arrow?.let { BoardArrow(it.first, it.second, BoardArrow.Paint.Custom(HINT_BLUE)) }),
        input = run.mover?.let { BoardInput.Move(it, Chess(run.fen).destinations()) } ?: BoardInput.None,
    )
}

/** "Black · replies automatically" */
@Composable
private fun Bar(name: String, note: String, end: String?, margin: Dp) {
    val soft = RcTheme.colors.textSoft
    Row(
        Modifier.fillMaxWidth().heightIn(min = RcSize.playerBarCompact).padding(horizontal = margin),
        Arrangement.spacedBy(RcSpacing.s4),
        Alignment.CenterVertically,
    ) {
        RcText(name, RcTextRole.UiStrong)
        RcText("· $note", RcTextRole.Ui, Modifier.weight(1f), color = soft)
        if (end != null) RcText(end, RcTextRole.Rating, Modifier.testTag("drill-count"), color = soft, textAlign = TextAlign.End)
    }
}

@Composable
private fun Words(state: DrillState, run: DrillRun, actions: DrillActions, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Column(modifier.widthIn(max = 560.dp).fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcProgressBar(state.progress, run.progress)
            RcText(run.progress, RcTextRole.Axis, Modifier.clearAndSetSemantics { }, color = colors.textSoft)
        }
        val closing = state.closing
        if (closing != null) {
            RcText(closing, RcTextRole.BodyLarge, Modifier.testTag("drill-complete").spoken())
            run.score?.let { RcText(DrillState.result(it), RcTextRole.Rating, color = colors.textSoft) }
            if (run.idea.isNotBlank()) RcText(state.words, RcTextRole.Body, color = colors.textSoft)
            return@Column
        }
        val isBeginning = run.ply == 0
        if (isBeginning && run.notice == null) RcText(state.instruction, RcTextRole.Button)
        RcText(
            state.words,
            RcTextRole.Body,
            Modifier.testTag("drill-words").spoken(),
            color = if (run.notice != null) colors.bad else Color.Unspecified,
        )
        if (isBeginning) {
            Column {
                RcText("New to this line?", RcTextRole.Ui, color = colors.textSoft)
                RcButton("Step Through the ${run.line.name} First", actions.study, variant = RcButtonVariant.Text)
            }
        }
    }
}

private fun Modifier.spoken(): Modifier = semantics { liveRegion = LiveRegionMode.Polite }

@Composable
private fun Buttons(state: DrillState, run: DrillRun, actions: DrillActions) {
    if (run.isComplete) {
        LearnButtons(
            second = {
                RcButton("Again", actions.restart, it.testTag("drill-again"), RcButtonVariant.Secondary, RcButtonSize.Large, RcIcon.Reload)
            },
        ) { modifier ->
            val main: @Composable (String, () -> Unit) -> Unit = { label, action ->
                RcButton(label, action, modifier.testTag("drill-next"), size = RcButtonSize.Large)
            }
            when (val save = state.save) {
                is DrillState.Save.NeedsMembership -> main(save.visitor.label("Save Lines", "Save Lines"), actions.join)
                DrillState.Save.Saving ->
                    RcButton("Saving…", {}, modifier, size = RcButtonSize.Large, loading = true, loadingLabel = "Saving…")
                DrillState.Save.Failed -> main("Try Again", actions.save)
                else -> main("Study the Ideas", actions.study)
            }
        }
    } else {
        LearnButtons(
            second = {
                RcButton(
                    "Restart",
                    actions.restart,
                    it.testTag("drill-restart"),
                    RcButtonVariant.Secondary,
                    RcButtonSize.Large,
                    enabled = state.isStarted,
                )
            },
        ) {
            RcButton(
                "Show the Move",
                actions.showMove,
                it.testTag("drill-show"),
                size = RcButtonSize.Large,
                icon = RcIcon.Hint,
                enabled = run.isPlayersTurn && !run.isShown,
            )
        }
    }
}

@Composable
private fun DrillSkeleton(window: LearnWindow) {
    val isWide = window.isWide(WIDE)
    StageSkeleton(isWide, if (isWide) window.stageWidth(beside = 180.dp) else window.phoneBoard(), bar = RcSize.playerBarCompact) {
        RcSkeleton(Modifier.width(220.dp).height(14.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(56.dp))
    }
}

private val WIDE = 700.dp
