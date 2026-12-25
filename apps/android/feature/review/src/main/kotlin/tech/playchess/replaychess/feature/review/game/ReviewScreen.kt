package tech.playchess.replaychess.feature.review.game

import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcEvalBar
import tech.playchess.replaychess.core.board.game.RcMoveList
import tech.playchess.replaychess.core.board.game.RcMoveStrip
import tech.playchess.replaychess.core.board.game.RcMoveStripStyle
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.game.RcReviewBar
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.chess.review.MomentRun
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.review.ReviewText
import tech.playchess.replaychess.core.chess.review.StoredEval
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ContactTopic
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcMenu
import tech.playchess.replaychess.core.designsystem.component.RcMenuItem
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetHeight
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.archive.SOURCE
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.StageMetrics
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.StagePanel
import tech.playchess.replaychess.feature.review.shared.boardAfter
import tech.playchess.replaychess.feature.review.shared.itemPly
import tech.playchess.replaychess.feature.review.shared.items
import tech.playchess.replaychess.feature.review.shared.look
import tech.playchess.replaychess.feature.review.shared.model
import tech.playchess.replaychess.feature.review.shared.opponent
import tech.playchess.replaychess.feature.review.shared.plyOfItem
import tech.playchess.replaychess.feature.review.shared.ratingLabel
import tech.playchess.replaychess.feature.review.shared.rememberSaveFile

/** RV2, RV3 and RV4: a game with its grades, the analysis while it runs, and the key moments. */
@Composable
internal fun ReviewScreen(route: AppRoute.Review) {
    val model = hiltViewModel<ReviewModel, ReviewModel.Factory> { it.create(route) }
    val services = LocalAppServices.current
    val overlays = LocalRcOverlays.current
    LifecycleStartEffect(model) {
        val hold = services.realtime.hold(RealtimeHold.Review)
        onStopOrDispose {
            hold.close()
            model.walk?.flushSoon()
        }
    }
    var wasShown by remember { mutableStateOf(false) }
    LifecycleResumeEffect(model) {
        // The first time it loads by itself.
        if (wasShown) model.shown()
        wasShown = true
        onPauseOrDispose { }
    }
    val isWorking = model.stage?.isWorking == true
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(model, isWorking) { if (isWorking) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.poll() } }
    LaunchedEffect(model.toast) {
        model.toast?.let(overlays::toast)
        model.toast = null
    }
    LaunchedEffect(model.walk?.toast) {
        model.walk?.toast?.let(overlays::toast)
        model.walk?.toast = null
    }
    DisposableEffect(Unit) {
        services.sounds.prepare()
        onDispose { }
    }
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        TopBar(model)
        when (val phase = model.phase) {
            ReviewModel.Phase.Loading -> Loading()
            ReviewModel.Phase.Ready -> model.line?.let { Stage(model, it) }
            else -> NoReview(phase, model::tryAgain)
        }
    }
}

@Composable
private fun TopBar(model: ReviewModel) {
    val navigator = LocalNavigator.current
    val back = when (model.route.source) {
        SOURCE -> "My Games"
        "home" -> "Home"
        "game_over" -> "Game"
        else -> null
    }
    RcTopBar(
        title = model.review?.opponent?.name?.let(ReviewText::title) ?: "Review",
        leading = { RcBackButton(back, navigator::pop) },
    ) {
        if (model.canAskCoach && model.phase == ReviewModel.Phase.Ready) {
            RcIconButton(
                RcIcon.AskCoach,
                if (model.walk == null) "Ask the Coach" else "Ask About This Move",
                variant = RcIconButtonVariant.Ghost,
            ) { navigator.push(model.coachRoute) }
        }
    }
}

@Composable
private fun NoReview(phase: ReviewModel.Phase, onRetry: () -> Unit) = StagePage {
    val navigator = LocalNavigator.current
    when (phase) {
        is ReviewModel.Phase.Locked -> MembersOnly(phase.reason, Modifier.padding(RcSpacing.screenMargin))
        is ReviewModel.Phase.Failed -> {
            val isOffline = phase.error.isConnectionProblem
            RcErrorState(
                "Couldn’t Load This Review",
                if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                art = if (isOffline) RcArt.Offline else RcArt.Error500,
                icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                action = RcAction("Try Again", onClick = onRetry),
            )
        }
        else -> RcEmptyState(
            "We Couldn’t Find That Review",
            "The link may be wrong, or this game isn’t one of yours.",
            art = RcArt.Error404,
            icon = RcIcon.Search,
            action = RcAction("Back to My Games") { navigator.push(AppRoute.Games()) },
        )
    }
}

@Composable
private fun Loading() = BoxWithConstraints(Modifier.fillMaxSize()) {
    val metrics = StageMetrics(maxWidth, maxHeight, RcSize.playerBar + RcSize.rowMove + RcSize.reviewBar)
    Column {
        RcPlayerBarSkeleton()
        Box(Modifier.fillMaxWidth(), Alignment.TopCenter) { RcSkeletonBoard(Modifier.size(metrics.board)) }
        RcSkeletonRegion(Modifier.padding(RcSpacing.screenMargin), label = "Loading the review…") { RcSkeletonText(lines = 4) }
    }
}

/** The board, what is around it, and the panel: under each other on a phone, side by side in a wide window. */
@Composable
private fun Stage(model: ReviewModel, line: ReviewLine) {
    var isExpanded by rememberSaveable { mutableStateOf(false) }
    var showsMoves by rememberSaveable { mutableStateOf(false) }
    val walk = model.walk
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val navigationBar = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        val size = StageMetrics(maxWidth, maxHeight - navigationBar, 0.dp, isExpanded)
        val player = if (size.isCompact) RcSize.playerBarCompact else RcSize.playerBar
        val strip = if (walk == null) RcSize.rowMove else 0.dp
        val metrics = size.copy(bars = if (size.isWide) player * 2 + RcSpacing.s24 else player + strip + RcSize.reviewBar)
        val panel = @Composable { modifier: Modifier ->
            StagePanel(isExpanded, metrics.canExpand, { isExpanded = it }, modifier, place = walk?.index) {
                Panel(model, metrics)
            }
        }
        val moves = @Composable {
            if (walk == null) {
                RcMoveStrip(
                    remember(line, model.grades) { line.items(model.grades) },
                    line.itemPly(model.ply),
                    onSelect = { model.show(line.plyOfItem(it)) },
                    style = RcMoveStripStyle.Review,
                    onList = { showsMoves = true },
                )
            }
        }
        if (metrics.isWide) {
            Row {
                Column(
                    Modifier.weight(1f).padding(vertical = RcSpacing.s12),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    PlayerLine(model, model.orientation.opposite, BoardEdge.Bottom, metrics, Modifier.width(metrics.board))
                    Board(model, line, metrics.board)
                    PlayerLine(model, model.orientation, BoardEdge.Top, metrics, Modifier.width(metrics.board))
                }
                Column(Modifier.width(StageMetrics.PanelWidth).fillMaxHeight().rcEdges(RcTheme.colors.border, left = true)) {
                    moves()
                    panel(Modifier.weight(1f))
                    Footer(model)
                }
            }
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                PlayerLine(model, model.orientation.opposite, BoardEdge.Bottom, metrics)
                Board(model, line, metrics.board)
                moves()
                panel(Modifier.weight(1f))
                Footer(model)
            }
        }
        Announcement(model.stage)
    }
    if (showsMoves) {
        RcSheet({ showsMoves = false }, title = "Moves", height = RcSheetHeight.Sixty, scrolls = false) {
            RcMoveList(
                remember(line, model.grades) { line.items(model.grades) },
                line.itemPly(model.ply),
                onSelect = {
                    model.show(line.plyOfItem(it))
                    showsMoves = false
                },
            )
        }
    }
}

/** What changed by itself on the screen, for TalkBack. */
@Composable
private fun Announcement(stage: Stage?) {
    val text = when (stage) {
        Stage.Done -> "Analysis ready"
        is Stage.Failed -> "Couldn’t finish analysis"
        is Stage.Writing -> "Finding your key moments"
        else -> null
    }
    // What is there from the start is read with the screen.
    val first = remember { text }
    if (text != null && text != first) {
        Box(
            Modifier.size(1.dp).semantics {
                liveRegion = LiveRegionMode.Polite
                contentDescription = text
            },
        )
    }
}

@Composable
private fun PlayerLine(model: ReviewModel, side: Side, edge: BoardEdge, metrics: StageMetrics, modifier: Modifier = Modifier) {
    val review = model.review ?: return
    val player = review.players[side]
    RcPlayerBar(
        RcPlayer(player.name, player.ratingLabel, style = player.look),
        edge,
        modifier,
        compact = metrics.isCompact,
        accessory = {
            // On top, beside the opponent.
            if (edge == BoardEdge.Bottom) {
                val value = model.evaluation
                RcEvalBar(value?.barPercent?.toFloat(), model.orientation, score = value?.let { scoreText(it, review.you) })
            }
        },
    )
}

/** "+0.4", "M3"; "0–1" when there is no move left. */
internal fun scoreText(value: StoredEval, viewer: Side): String =
    if (value.mateIn == 0) (if (value.code > 0) "1–0" else "0–1") else value.score(viewer)

@Composable
private fun Board(model: ReviewModel, line: ReviewLine, size: Dp) {
    val walk = model.walk
    if (walk != null) {
        val run = walk.run
        val board = run.board
        RcBoard(
            remember(board, model.orientation) { board.model(model.orientation) },
            Modifier.size(size),
            label = "Review board. ${board.label}",
            onEvent = { if (it is BoardEvent.Move) walk.play(it.move.uci) },
        )
        LaunchedEffect(walk, run.phase, run.linePlies, walk.index) {
            if (run.isLinePlaying) {
                delay(MomentRun.LINE_STEP_MILLIS)
                walk.step()
            }
        }
        return
    }
    val step by rememberUpdatedState(model::step)
    val far = with(LocalDensity.current) { SwipeDistance.toPx() }
    RcBoard(
        remember(line, model.ply, model.orientation, model.grades) { line.boardAfter(model.ply, model.orientation, model.grades) },
        Modifier.size(size).pointerInput(Unit) {
            var moved = 0f
            detectHorizontalDragGestures(
                onDragStart = { moved = 0f },
                onDragEnd = { if (moved < -far) step(1) else if (moved > far) step(-1) },
            ) { _, by -> moved += by }
        },
        label = "Game review board. ${line.positionLabel(model.ply)}",
    )
}

private val SwipeDistance = 24.dp

@Composable
private fun Panel(model: ReviewModel, metrics: StageMetrics) {
    val navigator = LocalNavigator.current
    val walk = model.walk
    if (walk == null) {
        SummaryPanel(model, metrics.isWide, metrics.isCompact)
    } else {
        val ask = { navigator.push(model.coachRoute) }
        MomentPanel(walk, showsBank = model.has("train"), onAsk = ask.takeIf { model.canAskCoach })
    }
}

@Composable
private fun Footer(model: ReviewModel) {
    val walk = model.walk
    if (walk != null) MomentFooter(model, walk) else SummaryFooter(model)
}

@Composable
private fun SummaryFooter(model: ReviewModel) {
    var showsMenu by remember { mutableStateOf(false) }
    val last = (model.line?.size ?: 0) - 1
    Box {
        RcReviewBar(
            primary(model),
            leading = listOf(RcControl("Previous Move", RcIcon.MovePrevious, enabled = model.ply >= 0) { model.step(-1) }),
            trailing = listOf(
                RcControl("Next Move", RcIcon.MoveNext, enabled = model.ply < last) { model.step(1) },
                RcControl("More", RcIcon.More, isOn = showsMenu, spoken = "More options") { showsMenu = true },
            ),
        )
        Box(Modifier.align(Alignment.TopEnd).padding(end = RcSpacing.screenMargin).size(RcSize.touchTarget)) {
            RcMenu(showsMenu, { showsMenu = false }, menu(model), alignEnd = true)
        }
    }
}

@Composable
private fun primary(model: ReviewModel): RcAction {
    val navigator = LocalNavigator.current
    return when (val stage = model.stage) {
        is Stage.Queued, Stage.Running, is Stage.Writing, null -> RcAction("Analysing… ${model.progress.percent}%", enabled = false) { }
        is Stage.Failed ->
            if (stage.retryable) {
                RcAction("Retry Analysis", RcIcon.Retry, loading = model.isRetrying, onClick = model::retry)
            } else {
                RcAction("Report a Problem") { navigator.push(AppRoute.Contact(ContactTopic.Bug, model.ref)) }
            }
        Stage.Skipped -> RcAction("Back to My Games") {
            if (model.route.source == SOURCE) navigator.pop() else navigator.push(AppRoute.Games())
        }
        Stage.NotReviewed -> RcAction("See Membership") { navigator.showPaywall(model.lockedReason) }
        Stage.Done ->
            if (model.moments.isEmpty()) {
                RcAction("Done") { navigator.push(AppRoute.ReviewComplete(model.ref)) }
            } else {
                // Someone whose membership ended can still read; the walk writes, so it is for members.
                RcAction(ReviewCopy.startReview(model.moments.size)) {
                    if (model.isMember) model.startReview() else navigator.showPaywall(model.lockedReason)
                }
            }
    }
}

@Composable
private fun menu(model: ReviewModel): List<RcMenuItem> {
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val scope = rememberCoroutineScope()
    val isDone = model.stage == Stage.Done
    var isLoading by remember { mutableStateOf(false) }
    val failed = { overlays.toast(RcToast(ReviewCopy.NO_PGN, RcToastKind.Error)) }
    val save = rememberSaveFile(PGN_TYPE) { if (it) overlays.toast(RcToast("PGN saved", RcToastKind.Success)) else failed() }
    return buildList {
        add(RcMenuItem("Flip Board", RcIcon.FlipBoard, onClick = model::flip))
        if (model.has("review-share") && model.isMember) {
            add(RcMenuItem("Share Analysis", RcIcon.ShareReview, enabled = isDone) { navigator.push(AppRoute.ReviewShare(model.ref)) })
        }
        if (model.canAskCoach) add(RcMenuItem("Ask the Coach", RcIcon.AskCoach) { navigator.push(model.coachRoute) })
        add(
            RcMenuItem("Download PGN", RcIcon.Download, enabled = isDone && !isLoading) {
                val review = model.review ?: return@RcMenuItem
                isLoading = true
                scope.launch {
                    try {
                        save(ReviewCopy.pgnName(review), model.pgn().encodeToByteArray())
                    } catch (_: ApiException) {
                        failed()
                    }
                    isLoading = false
                }
            },
        )
        model.review?.game?.legend?.let { legend ->
            add(RcMenuItem("Compare with ${legend.name}", RcIcon.Compare) { navigator.push(AppRoute.LegendCompare(model.ref)) })
        }
        add(RcMenuItem("How We Grade Moves", RcIcon.Info) { navigator.push(AppRoute.HowWeGrade) })
        add(RcMenuItem("Back to the Game", RcIcon.Back) { navigator.push(AppRoute.Game(model.ref)) })
    }
}

private const val PGN_TYPE = "application/x-chess-pgn"

@Composable
private fun MomentFooter(model: ReviewModel, walk: MomentWalk) {
    val navigator = LocalNavigator.current
    val scope = rememberCoroutineScope()
    val next = { walk.go(walk.index + 1) }
    RcReviewBar(
        when {
            walk.run.phase.isAsking -> RcAction("Reveal the Answer", onClick = walk::reveal)
            walk.isLast -> RcAction("Finish Review", loading = walk.isFinishing) {
                scope.launch {
                    walk.finish()
                    navigator.replace(AppRoute.ReviewComplete(model.ref))
                }
            }
            else -> RcAction("Next Moment", onClick = next)
        },
        leading = listOf(
            RcControl("Previous Moment", RcIcon.MovePrevious, spoken = if (walk.index == 0) "Back to the Summary" else null) { model.previousMoment() },
        ),
        trailing = listOf(
            RcControl("Next Moment", RcIcon.MoveNext, enabled = !walk.isLast && (walk.isAnswered(walk.index) || !walk.run.phase.isAsking), onClick = next),
        ),
    )
}
