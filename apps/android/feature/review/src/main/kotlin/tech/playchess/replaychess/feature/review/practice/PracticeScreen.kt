package tech.playchess.replaychess.feature.review.practice

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcControlBar
import tech.playchess.replaychess.core.board.game.RcMoveOverline
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.practice.PracticeText
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.PracticeContext
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.compare.CompareModel
import tech.playchess.replaychess.feature.review.shared.BoardStage
import tech.playchess.replaychess.feature.review.shared.CoachBlock
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.NoteTone
import tech.playchess.replaychess.feature.review.shared.ReviewNote
import tech.playchess.replaychess.feature.review.shared.StageMetrics
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.targetsOf

/** RV11: a position played on against the engine. */
@Composable
internal fun PracticeScreen(route: AppRoute.Practice) = PracticeScreen(hiltViewModel<PracticeModel, PracticeModel.Factory> { it.create(route) })

@Composable
internal fun PracticeScreen(model: PracticeModel) {
    val navigator = LocalNavigator.current
    val services = LocalAppServices.current
    val phase = model.phase
    DisposableEffect(Unit) {
        services.sounds.prepare()
        onDispose { }
    }
    if (phase is PracticeModel.Phase.Ready) {
        // The engine rests while nobody looks at it.
        LifecycleResumeEffect(phase.session) {
            phase.session.start()
            onPauseOrDispose { phase.session.stop() }
        }
    }
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        RcTopBar(title = "Practice", leading = { RcBackButton(null, navigator::pop) }) {
            if (phase is PracticeModel.Phase.Ready) RcIconButton(RcIcon.FlipBoard, "Flip Board", onClick = model::flip)
        }
        when (phase) {
            PracticeModel.Phase.Loading -> Loading()
            is PracticeModel.Phase.Ready -> Stage(model, phase.context, phase.session)
            else -> NoPosition(phase, model::load)
        }
    }
}

@Composable
private fun NoPosition(phase: PracticeModel.Phase, onRetry: () -> Unit) = StagePage {
    val navigator = LocalNavigator.current
    when (phase) {
        is PracticeModel.Phase.Locked -> MembersOnly(phase.reason, Modifier.padding(RcSpacing.screenMargin))
        is PracticeModel.Phase.Failed -> {
            val isOffline = phase.error.isConnectionProblem
            if (isOffline) OnReconnect(onRetry)
            RcErrorState(
                "Couldn’t Load the Position",
                if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                art = if (isOffline) RcArt.Offline else RcArt.Error500,
                icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                action = RcAction("Try Again", onClick = onRetry),
            )
        }
        PracticeModel.Phase.Illegal -> RcEmptyState(
            "This Position Isn’t Legal",
            "A practice position needs one king for each side, no pawns on the first or last rank, and the side that just moved must not be in check.",
            art = RcArt.Error404,
            icon = RcIcon.SettingsBoard,
            action = RcAction("Go Back", onClick = navigator::pop),
        )
        else -> RcEmptyState(
            "We Couldn’t Find That Position",
            "Practice opens from one of your finished games or a legend position.",
            art = RcArt.Error404,
            icon = RcIcon.Search,
            action = RcAction("Go to My Games") { navigator.switchTab(AppTab.Review) },
        )
    }
}

@Composable
private fun Loading() = BoxWithConstraints(Modifier.fillMaxSize()) {
    val metrics = StageMetrics(maxWidth, maxHeight, RcSize.playerBar * 2 + RcSize.controlBar)
    Column {
        RcPlayerBarSkeleton()
        Box(Modifier.fillMaxWidth(), Alignment.TopCenter) { RcSkeletonBoard(Modifier.size(metrics.board)) }
        RcPlayerBarSkeleton()
        RcSkeletonRegion(Modifier.padding(RcSpacing.screenMargin), label = "Loading the position…") { RcSkeletonText(lines = 3) }
    }
}

@Composable
private fun Stage(model: PracticeModel, context: PracticeContext, session: PracticeSession) {
    val orientation = model.orientation(session)
    val services = LocalAppServices.current
    val isOnline by services.system.online.collectAsStateWithLifecycle()
    BoardStage(
        top = { metrics, modifier -> PlayerLine(model, session, orientation.opposite, BoardEdge.Bottom, metrics, modifier) },
        board = { Board(session, orientation, it) },
        bottom = { metrics, modifier -> PlayerLine(model, session, orientation, BoardEdge.Top, metrics, modifier) },
        strip = null,
        footer = { Controls(model, context, session) },
        footerHeight = RcSize.controlBar,
        isPlayed = true,
        // A new hint stands first and the panel goes back to its top: a small phone has room for little else.
        place = session.hint,
    ) {
        val colors = RcTheme.colors
        Hint(session)
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            context.fromLabel?.let { RcMoveOverline(it) }
            RcMoveProse(context.title, RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
            RcText(session.intro, RcTextRole.ButtonSecondary, color = colors.textSoft)
        }
        Status(session)
        if (!isOnline && model.hasCoach) RcText(PracticeText.OFFLINE, RcTextRole.Ui, color = colors.textSoft)
        context.planLine?.let { CoachBlock(it) }
        if (session.game.line.size > 0) Moves(session)
    }
}

@Composable
private fun PlayerLine(model: PracticeModel, session: PracticeSession, side: Side, edge: BoardEdge, metrics: StageMetrics, modifier: Modifier) {
    val isMine = side == session.game.human
    val user = model.user
    val player = if (isMine) {
        RcPlayer(user?.name?.ifEmpty { null } ?: "You", picture = user?.avatarUrl?.let { picture(it) }, seed = user?.ref.orEmpty())
    } else {
        RcPlayer("Engine", session.elo.toString(), style = RcAvatarStyle.Ink)
    }
    RcPlayerBar(
        player,
        edge,
        modifier,
        note = RcPlayerNote(if (isMine) session.memberNote else session.engineNote, pulses = !isMine && session.isThinking),
        isToMove = session.viewed == null && session.game.end == null && session.game.line.turn == side,
        compact = metrics.isCompact,
    )
}

/** Null until it is there: the letters of the name stand in its place. */
@Composable
private fun picture(url: String): Painter? {
    val painter = rememberAsyncImagePainter(url)
    val state by painter.state.collectAsState()
    return painter.takeIf { state is AsyncImagePainter.State.Success }
}

@Composable
private fun Board(session: PracticeSession, orientation: Side, size: Dp) {
    val line = session.shown
    val arrow = session.hint?.arrow?.takeIf { session.viewed == null }
    RcBoard(
        BoardModel(
            fen = line.fen,
            orientation = orientation,
            lastMove = line.lastMove?.let { UciMove(it.from, it.to) },
            check = line.checkSquare,
            arrows = listOfNotNull(arrow?.let { BoardArrow(it.from, it.to, BoardArrow.Paint.Custom(CompareModel.LegendArrow)) }),
            input = if (session.canPlay) BoardInput.Move(session.game.human, targetsOf(line.fen)) else BoardInput.None,
        ),
        Modifier.size(size),
        label = session.boardLabel,
        onEvent = { if (it is BoardEvent.Move) session.play(it.move.uci) },
    )
}

@Composable
private fun Hint(session: PracticeSession) {
    val hint = session.hint ?: return
    ReviewNote(NoteTone.Plain, Modifier.testTag("practice-hint").semantics { liveRegion = LiveRegionMode.Polite }) {
        RcMoveProse(hint.text, RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
    }
}

@Composable
private fun ColumnScope.Status(session: PracticeSession) {
    val colors = RcTheme.colors
    val result = session.game.resultText.takeIf { session.viewed == null }
    if (result != null) {
        val isWon = session.game.end?.winner == session.game.human
        ReviewNote(if (isWon) NoteTone.Good else NoteTone.Plain, Modifier.testTag("practice-result").semantics { liveRegion = LiveRegionMode.Polite }) {
            RcText(result, RcTextRole.Button, color = colors.text)
        }
        return
    }
    val status = session.status ?: return
    FlowRow(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.touchTarget)
            .background(colors.bg)
            .border(RcStroke.hairline, colors.border)
            .padding(horizontal = RcSpacing.s12, vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalArrangement = Arrangement.Center,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        when {
            session.hasFailed -> Unit
            session.isThinking || !session.isReady -> RcSpinner()
            else -> Spacer(Modifier.size(6.dp).background(colors.good, CircleShape))
        }
        RcText(
            status,
            RcTextRole.UiStrong,
            Modifier.weight(1f).testTag("practice-status").semantics { liveRegion = LiveRegionMode.Polite },
            color = if (session.hasFailed) colors.bad else colors.text,
        )
        if (session.hasFailed) RcButton("Retry", session::retry, variant = RcButtonVariant.Secondary, size = RcButtonSize.Small)
        if (session.viewed != null) {
            RcButton("Back to the Game", { session.view(session.game.line.size) }, variant = RcButtonVariant.Secondary, size = RcButtonSize.Small)
        }
    }
}

@Composable
private fun Moves(session: PracticeSession) = FlowRow(
    Modifier.semantics { contentDescription = "Moves played" },
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
) {
    val current = session.viewed ?: session.game.line.size
    session.game.labels.forEachIndexed { index, label ->
        RcChip(label, index + 1 == current, { session.view(index + 1) })
    }
}

@Composable
private fun Controls(model: PracticeModel, context: PracticeContext, session: PracticeSession) {
    val navigator = LocalNavigator.current
    val ref = model.gameRef
    RcControlBar(
        listOfNotNull(
            RcControl("Compare", RcIcon.Compare) {
                if (model.route.source == CompareModel.SOURCE) navigator.pop() else ref?.let { navigator.push(AppRoute.LegendCompare(it)) }
            }.takeIf { context.compareHref != null && ref != null },
            RcControl("Take Back", RcIcon.TakeBack, enabled = session.canTakeBack, onClick = session::takeBack),
            RcControl("Reset", RcIcon.Reload, enabled = session.canReset, onClick = session::reset),
            RcControl(
                if (session.hint?.level == 1) "Show Arrow" else "Hint",
                RcIcon.Hint,
                enabled = session.canHint || session.isSearching,
                loading = session.isSearching,
                onClick = session::showHint,
            ),
        ),
    )
}
