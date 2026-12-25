package tech.playchess.replaychess.feature.learn.lesson

import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.ParagraphStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.RcMoveField
import tech.playchess.replaychess.core.board.game.rememberScreenReader
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.lesson.LessonChallenge
import tech.playchess.replaychess.core.chess.lesson.LessonPhase
import tech.playchess.replaychess.core.chess.lesson.LessonRing
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.chess.lesson.LessonView
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.Lesson
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSerif
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.HINT_BLUE
import tech.playchess.replaychess.feature.learn.support.ImmersivePage
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnWindow
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.StageSkeleton
import tech.playchess.replaychess.feature.learn.support.checkedKing
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.openForMember

/** What can be done in a lesson. */
internal class LessonActions(
    val back: () -> Unit = {},
    val load: () -> Unit = {},
    val togglePlay: () -> Unit = {},
    val next: () -> Unit = {},
    val previous: () -> Unit = {},
    val hint: () -> Unit = {},
    val showMove: () -> Unit = {},
    val move: (String) -> Unit = {},
    val changeSpeed: () -> Unit = {},
    val openStory: () -> Unit = {},
    val finish: () -> Unit = {},
    val seeMembership: () -> Unit = {},
    val openLegends: () -> Unit = {},
)

@Composable
internal fun LessonScreen(slug: String, source: LessonSource?) {
    val model = hiltViewModel<LessonViewModel, LessonViewModel.Factory> { it.create(slug, source) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    LaunchedEffect(model) { model.updated.collect { overlays.toast(RcToast("This lesson was updated. Reloading…")) } }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { model.pause() }
    KeepsScreenOn(state.run?.isPlaying == true)
    val clicked = { event: String -> model.analytics.track(event, mapOf("lesson" to slug)) }
    val finish = state.finish
    if (finish != null) {
        val backToLessons = { navigator.replace(AppRoute.Legend(finish.lesson.legend.slug)) }
        BackHandler { navigator.pop() }
        LessonCompletePage(
            finish,
            state.viewer.showsPractice,
            LessonCompleteActions(
                close = navigator::pop,
                next = { next ->
                    clicked("learn_lesson_next_clicked")
                    navigator.replace(AppRoute.Lesson(next, source ?: LessonSource.Legend))
                },
                replay = model::replay,
                playItOut = { position ->
                    clicked("learn_lesson_play_it_out_clicked")
                    navigator.openForMember(AppRoute.LegendGame(position, LegendEntry.Lesson), state.viewer, model.analytics, "lesson")
                },
                backToLessons = backToLessons,
            ),
        )
    } else {
        LessonPage(
            state,
            LessonActions(
                back = navigator::pop,
                load = model::load,
                togglePlay = model::togglePlay,
                next = model::next,
                previous = model::previous,
                hint = model::hint,
                showMove = model::showMove,
                move = model::move,
                changeSpeed = model::changeSpeed,
                openStory = model::openStory,
                finish = model::finish,
                seeMembership = { navigator.showPaywall(state.viewer.paywall) },
                openLegends = { navigator.replace(AppRoute.Learn(LearnSection.Legends())) },
            ),
        )
    }
}

/** The narration runs for minutes without a touch. */
@Composable
private fun KeepsScreenOn(isOn: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, isOn) {
        view.keepScreenOn = isOn
        onDispose { view.keepScreenOn = false }
    }
}

/** LN6: the player. */
@Composable
internal fun LessonPage(state: LessonState, actions: LessonActions) {
    val lesson = state.lesson
    val run = state.run
    val view = remember(run) { run?.view }
    var showsStory by rememberSaveable { mutableStateOf(false) }
    ImmersivePage(
        if (lesson == null || view == null) "Lesson" else LessonWords.bar(lesson, view.challenge),
        actions.back,
        trailing = {
            if (lesson != null) {
                RcIconButton(RcIcon.TabLearn, "The Story of the Game", variant = RcIconButtonVariant.Ghost) {
                    actions.openStory()
                    showsStory = true
                }
            }
        },
    ) { window ->
        when {
            lesson != null && run != null && view != null -> Player(state, lesson, run, view, window, actions)
            state.error != null -> LearnColumn(insets = true) { Failure(state.error, state.isRetrying, actions) }
            else -> LessonSkeleton(window)
        }
    }
    if (showsStory && lesson != null) {
        RcSheet({ showsStory = false }, title = "${lesson.title}: the story") {
            RcOverline("${lesson.whiteName} vs ${lesson.blackName}", heading = false)
            RcText(AnnotatedString(lesson.story.curly(), STORY, STORY_LINES), RcTextRole.BodyLarge, Modifier.testTag("lesson-story").padding(bottom = RcSpacing.s16))
        }
    }
}

@Composable
private fun Failure(error: ApiError, isRetrying: Boolean, actions: LessonActions) = when {
    error.status == 402 || error.code == ApiErrorCode.SUBSCRIPTION_REQUIRED -> RcEmptyState(
        "Lessons Are for Members",
        "The coach narrates the game, and you find the legend’s moves on the board.",
        art = RcArt.EntryLegend,
        action = RcAction("See Membership", onClick = actions.seeMembership),
        link = RcAction("Browse Legends", onClick = actions.openLegends),
    )
    error.code == ApiErrorCode.NOT_FOUND -> RcEmptyState(
        "We Couldn’t Find That Lesson",
        "It may have moved. The legends and their positions are still there.",
        art = RcArt.Error404,
        action = RcAction("Browse Legends", onClick = actions.openLegends),
    )
    else -> LoadFailure(
        error,
        "The Lesson Didn’t Load",
        "Something went wrong on our side. Try again in a moment.",
        actions.load,
        isRetrying,
    )
}

/** The board, the coach and the transport bar. */
@Composable
private fun Player(state: LessonState, lesson: Lesson, run: LessonRun, view: LessonView, window: LearnWindow, actions: LessonActions) {
    val colors = RcTheme.colors
    val transport: @Composable () -> Unit = { Transport(run, view, state.isFinishing, actions) }
    when {
        window.isWide(WIDE) -> Row(Modifier.fillMaxSize()) {
            val board = window.board()
            Column(Modifier.padding(horizontal = RcSpacing.s24).width(board)) {
                Meta(lesson, view, margin = 0.dp)
                Board(lesson, view, board, actions)
            }
            Column(Modifier.weight(1f).fillMaxHeight().background(colors.surface).rcEdges(colors.border, left = true)) {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(RcSpacing.s24)) {
                    Coach(lesson, run, view, actions)
                }
                transport()
            }
        }
        window.hasLargeText -> Column(Modifier.fillMaxSize()) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                Meta(lesson, view, RcSpacing.screenMargin)
                Board(lesson, view, window.width, actions)
                Coach(lesson, run, view, actions, Modifier.padding(RcSpacing.screenMargin))
            }
            transport()
        }
        else -> Column(Modifier.fillMaxSize()) {
            Meta(lesson, view, RcSpacing.screenMargin)
            val board = window.board()
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Board(lesson, view, board, actions) }
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .background(colors.surface)
                    .rcEdges(colors.border, top = true)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
            ) { Coach(lesson, run, view, actions) }
            transport()
        }
    }
}

@Composable
private fun Meta(lesson: Lesson, view: LessonView, margin: Dp) {
    val soft = RcTheme.colors.textSoft
    // The stars go below the game when both do not fit on one line.
    FlowRow(
        Modifier.fillMaxWidth().heightIn(min = 36.dp).padding(horizontal = margin, vertical = RcSpacing.s4),
        Arrangement.SpaceBetween,
        Arrangement.Center,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(LessonWords.game(lesson), RcTextRole.Ui, Modifier.padding(end = RcSpacing.s8), color = soft)
        RcText(view.starsLine, RcTextRole.Axis, Modifier.testTag("lesson-stars"), color = soft)
    }
}

@Composable
private fun Board(lesson: Lesson, view: LessonView, size: Dp, actions: LessonActions) {
    RcBoard(boardOf(lesson, view), Modifier.width(size), BoardLook.Lesson, label = view.boardLabel) { event ->
        if (event is BoardEvent.Move) actions.move(event.move.uci)
    }
}

@Composable
private fun boardOf(lesson: Lesson, view: LessonView): BoardModel = remember(lesson, view) {
    BoardModel(
        view.fen,
        lesson.orient,
        lastMove = view.lastMove?.let { UciMove(it.first, it.second) },
        check = checkedKing(view.fen),
        rings = view.rings.associate { it.square to if (it.kind == LessonRing.Kind.HINT) HINT_BLUE else Color(it.kind.color) },
        badges = view.badge?.let { mapOf(it.square to lessonBadge(it.quality)) }.orEmpty(),
        input = view.mover?.let { BoardInput.Move(it, Chess(view.fen).destinations()) } ?: BoardInput.None,
    )
}

/** What the coach says, and the help at a question. */
@Composable
private fun Coach(lesson: Lesson, run: LessonRun, view: LessonView, actions: LessonActions, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.sheetGap)) {
        if (view.challenge.total > 0) Challenge(view.challenge)
        val said = LessonWords.coach(run, view)
        if (said.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcAvatarView(lesson.legend.name, size = RcSize.avatarS, style = RcAvatarStyle.Ink)
                Crossfade(
                    said to (run.phase == LessonPhase.WRONG),
                    Modifier
                        .weight(1f)
                        .padding(top = RcSpacing.s4)
                        .testTag("lesson-text")
                        .semantics { if (view.isAnnounced) liveRegion = LiveRegionMode.Polite },
                    RcMotion.coachSentence.spec(RcTheme.reduceMotion),
                    label = "coach",
                ) { (text, isWrong) -> RcText(text, RcTextRole.Body, color = if (isWrong) colors.bad else colors.text) }
            }
        }
        if (run.isGuessing) {
            LearnButtons(
                second = {
                    RcButton(
                        view.showMoveLabel.curly(),
                        actions.showMove,
                        it.heightIn(min = RcSize.touchTarget).testTag("lesson-show"),
                        RcButtonVariant.Secondary,
                    )
                },
            ) {
                RcButton(
                    "Hint",
                    actions.hint,
                    it.heightIn(min = RcSize.touchTarget).testTag("lesson-hint"),
                    RcButtonVariant.Secondary,
                    icon = RcIcon.Hint,
                    enabled = view.canHint,
                )
            }
            if (rememberScreenReader()) RcMoveField(view.fen, { actions.move(it.uci) })
        }
        view.doneLine?.let { RcText(it, RcTextRole.Button, Modifier.testTag("lesson-finished"), color = colors.good) }
    }
}

@Composable
private fun Challenge(challenge: LessonChallenge) {
    val colors = RcTheme.colors
    Row(
        Modifier.clearAndSetSemantics { contentDescription = challenge.description },
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        RcOverline(challenge.label, heading = false)
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            challenge.marks.forEach { mark ->
                val color = when (mark) {
                    LessonChallenge.Mark.DONE -> colors.accent
                    LessonChallenge.Mark.CURRENT -> colors.accent.copy(alpha = 0.5f)
                    LessonChallenge.Mark.PENDING -> colors.borderStrong
                }
                Spacer(Modifier.size(22.dp, 3.dp).background(color))
            }
        }
    }
}

@Composable
private fun Transport(run: LessonRun, view: LessonView, isFinishing: Boolean, actions: LessonActions) {
    val colors = RcTheme.colors
    Box(
        Modifier
            .fillMaxWidth()
            .background(colors.surface)
            .rcEdges(colors.border, top = true)
            .navigationBarsPadding()
            .heightIn(min = RcSize.reviewBar)
            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
        contentAlignment = Alignment.Center,
    ) {
        if (run.phase == LessonPhase.DONE) {
            RcButton(
                "Finish Lesson",
                actions.finish,
                Modifier.fillMaxWidth().testTag("lesson-finish"),
                size = RcButtonSize.Large,
                loading = isFinishing,
            )
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                RcIconButton(RcIcon.StepBack, "Previous Move", variant = RcIconButtonVariant.Outline, enabled = view.canGoBack, onClick = actions.previous)
                RcIconButton(
                    if (run.isPlaying) RcIcon.PauseMoves else RcIcon.PlayMoves,
                    if (run.isGuessing) "Find the Move on the Board" else view.actionLabel,
                    Modifier.testTag("lesson-play"),
                    if (run.isPlaying || run.isGuessing) RcIconButtonVariant.Outline else RcIconButtonVariant.Solid,
                    enabled = !run.isGuessing,
                    onClick = actions.togglePlay,
                )
                RcProgressBar(view.progress.toFloat(), "Lesson", Modifier.weight(1f).padding(horizontal = RcSpacing.s4))
                RcIconButton(
                    RcIcon.StepForward,
                    "Next Move",
                    Modifier.testTag("lesson-next"),
                    RcIconButtonVariant.Outline,
                    enabled = view.canGoOn,
                    onClick = actions.next,
                )
                RcButton(
                    run.speed.label,
                    actions.changeSpeed,
                    Modifier.testTag("lesson-speed"),
                    RcButtonVariant.Secondary,
                    RcButtonSize.Large,
                    description = "Narration speed ${run.speed.label}",
                )
            }
        }
    }
}

@Composable
private fun LessonSkeleton(window: LearnWindow) =
    StageSkeleton(window.isWide(WIDE), window.board(), bar = 36.dp, PaddingValues(horizontal = RcSpacing.screenMargin)) {
        RcSkeleton(Modifier.width(120.dp).height(12.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(60.dp))
    }

/** The words need their place on a short phone too. */
private fun LearnWindow.board(): Dp = when {
    isWide(WIDE) -> minOf(RcSize.maxBoardPlay, width * 0.58f, height - 80.dp)
    hasLargeText -> width
    else -> minOf(width, height - 270.dp)
}.coerceAtLeast(RcSize.minBoard)

/** The story is told in the serif's italic. */
private val STORY = SpanStyle(fontFamily = RcSerif, fontStyle = FontStyle.Italic, fontSize = 20.sp)
private val STORY_LINES = ParagraphStyle(lineHeight = 27.sp)
private val WIDE = 700.dp
