package tech.playchess.replaychess.feature.review.compare

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.game.RcReviewBar
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.ComparedRow
import tech.playchess.replaychess.core.data.model.DivergedBy
import tech.playchess.replaychess.core.data.model.Divergence
import tech.playchess.replaychess.core.data.model.LegendComparison
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.CompareTab
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.compare.CompareModel.LineSide
import tech.playchess.replaychess.feature.review.shared.BoardStage
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.StageMetrics
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.look
import tech.playchess.replaychess.feature.review.shared.ratingLabel
import tech.playchess.replaychess.feature.review.shared.swipeSteps

/** RV8: your game and the legend's from the same position. */
@Composable
internal fun CompareScreen(route: AppRoute.LegendCompare) = CompareScreen(hiltViewModel<CompareModel, CompareModel.Factory> { it.create(route) })

@Composable
internal fun CompareScreen(model: CompareModel) {
    val navigator = LocalNavigator.current
    LifecycleResumeEffect(model) { onPauseOrDispose { model.narration?.pause() } }
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        RcTopBar(
            title = model.compare?.let { "You and ${it.legend.name}" } ?: "Compare",
            leading = { RcBackButton(null, navigator::pop) },
        ) {
            model.coach?.let { coach ->
                RcIconButton(RcIcon.AskCoach, "Ask the Coach", variant = RcIconButtonVariant.Ghost) { navigator.push(coach) }
            }
        }
        when (val phase = model.phase) {
            CompareModel.Phase.Loading -> Loading()
            CompareModel.Phase.Ready -> model.compare?.let { Stage(model, it) }
            else -> NoComparison(phase, model::tryAgain)
        }
    }
}

@Composable
private fun NoComparison(phase: CompareModel.Phase, onRetry: () -> Unit) = StagePage {
    val navigator = LocalNavigator.current
    when (phase) {
        is CompareModel.Phase.Locked -> MembersOnly(phase.reason, Modifier.padding(RcSpacing.screenMargin))
        is CompareModel.Phase.Failed -> {
            val isOffline = phase.error.isConnectionProblem
            if (isOffline) OnReconnect(onRetry)
            RcErrorState(
                "Couldn’t Load the Comparison",
                if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                art = if (isOffline) RcArt.Offline else RcArt.Error500,
                icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                action = RcAction("Try Again", onClick = onRetry),
            )
        }
        else -> RcEmptyState(
            "No Comparison for This Game",
            "A comparison needs a game that started from a legend’s position.",
            art = RcArt.Legend,
            icon = RcIcon.Compare,
            action = RcAction("Back to the Review", onClick = navigator::pop),
        )
    }
}

@Composable
private fun Loading() = BoxWithConstraints(Modifier.fillMaxSize()) {
    val metrics = StageMetrics(maxWidth, maxHeight, RcSize.playerBar + StripHeight + RcSize.reviewBar)
    Column {
        RcPlayerBarSkeleton()
        Box(Modifier.fillMaxWidth(), Alignment.TopCenter) { RcSkeletonBoard(Modifier.size(metrics.board)) }
        RcSkeletonRegion(Modifier.padding(RcSpacing.screenMargin), label = "Loading the comparison…") { RcSkeletonText(lines = 4) }
    }
}

/** The stepper and the tabs. */
private val StripHeight = RcSize.touchTarget * 2

@Composable
private fun Stage(model: CompareModel, compare: LegendComparison) {
    val name = compare.legend.name
    BoardStage(
        top = { metrics, modifier -> PlayerLine(compare, compare.you.opposite, BoardEdge.Bottom, metrics, modifier) },
        board = { size ->
            model.board?.let { board ->
                RcBoard(board, Modifier.size(size).swipeSteps { model.show(model.position + it) }, label = model.boardLabel)
            }
        },
        bottom = { metrics, modifier -> PlayerLine(compare, compare.you, BoardEdge.Top, metrics, modifier) },
        strip = {
            Column(Modifier.background(RcTheme.colors.surface)) {
                Stepper(model, name)
                RcTabs(CompareTab.entries.map { RcOption(it, CompareText.title(it, name)) }, model.tab, model::open)
            }
        },
        stripHeight = StripHeight,
        footer = { Footer(model) },
        place = model.tab,
    ) {
        when (model.tab) {
            CompareTab.Explanation -> Explanation(model, compare)
            CompareTab.YourMoves -> Moves(model, compare, LineSide.Yours, compare.yourLine.rows, CompareText.yourMoves(compare))
            CompareTab.LegendMoves -> Moves(model, compare, LineSide.Legend, compare.legendLine.rows, CompareText.legendMoves(compare))
            CompareTab.Practice -> {
                RcMoveProse(CompareText.practice(compare), RcTextRole.Body, color = RcTheme.colors.text)
                RcText("Engine ${compare.practice.botElo} · untimed · not rated", RcTextRole.Ui, color = RcTheme.colors.textSoft)
            }
        }
    }
}

@Composable
private fun PlayerLine(compare: LegendComparison, side: Side, edge: BoardEdge, metrics: StageMetrics, modifier: Modifier) {
    val player = compare.players[side]
    RcPlayerBar(RcPlayer(player.name, player.ratingLabel, style = player.look), edge, modifier, compact = metrics.isCompact)
}

/** "Your line · Move 12.Ba4" with ‹ ›, and the way back to the split. */
@Composable
private fun Stepper(model: CompareModel, name: String) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.touchTarget)
        .rcEdges(RcTheme.colors.borderSubtle, bottom = true)
        .padding(start = RcSpacing.screenMargin, end = RcSpacing.s8),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
    verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f).semantics(mergeDescendants = true) { }) {
        RcText(if (model.side == LineSide.Yours) "Your line" else "$name’s line", RcTextRole.Overline, color = RcTheme.colors.textSoft, maxLines = 1)
        RcText(model.positionLabel, RcTextRole.MoveReview, Modifier.testTag("compare-move"), color = RcTheme.colors.text, maxLines = 1)
    }
    model.split?.let { split ->
        if (!model.isAtSplit || model.isNarrated) {
            RcButton("To the Split", { model.show(split.ply) }, variant = RcButtonVariant.Text, size = RcButtonSize.Small)
        }
    }
    RcIconButton(RcIcon.MovePrevious, "Previous Move", enabled = model.position > 0) { model.show(model.position - 1) }
    RcIconButton(RcIcon.MoveNext, "Next Move", enabled = model.position < model.last) { model.show(model.position + 1) }
}

// The tabs

@Composable
private fun ColumnScope.Explanation(model: CompareModel, compare: LegendComparison) {
    val colors = RcTheme.colors
    val name = compare.legend.name
    val narration = model.narration
    RcText(listOfNotNull(compare.legend.title, compare.legend.year).joinToString(" · "), RcTextRole.Overline, color = colors.textSoft)
    RcMoveProse(compare.paragraph, RcTextRole.Body, color = colors.text)
    CompareText.chances(compare)?.let { chances ->
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            if (chances.isPending) RcSpinner()
            RcText(chances.text, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = if (chances.isPending) colors.textSoft else colors.text)
        }
    }
    model.split?.takeIf { model.isAtSplit && !model.isNarrated }?.let { ArrowKey(it, name) }
    if (narration != null) {
        Narration(narration)
    } else {
        RcText("Your moves and $name’s are in the other tabs.", RcTextRole.Ui, color = colors.textSoft)
    }
}

/** What the two arrows mean. */
@Composable
private fun ArrowKey(split: Divergence, name: String) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
    val who = if (split.by == DivergedBy.User) "You" else "The game"
    ArrowName(CompareModel.YourArrow, "$who: ${split.moveLabel}${split.userSan}")
    ArrowName(CompareModel.LegendArrow, "$name: ${split.moveLabel}${split.legendSan}")
}

@Composable
private fun ArrowName(color: Color, text: String) = Row(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    Spacer(Modifier.size(16.dp, 4.dp).background(color))
    RcMoveProse(text, RcTextRole.Ui, color = RcTheme.colors.text)
}

@Composable
private fun Narration(player: NarrationPlayer) {
    val colors = RcTheme.colors
    if (player.hasAudio) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcIconButton(
                if (player.isPlaying) RcIcon.PauseMoves else RcIcon.PlayMoves,
                if (player.isPlaying) "Pause" else "Play",
                variant = RcIconButtonVariant.Outline,
                loading = player.isLoading,
                onClick = player::toggle,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcProgressBar(player.progress, "Narration")
                RcText(
                    "${NarrationPlayer.clock(player.time)} / ${NarrationPlayer.clock(player.length)} · narrated",
                    RcTextRole.Tag,
                    color = colors.textSoft,
                )
            }
            val rate = NarrationPlayer.rateLabel(player.rate)
            RcButton(rate, player::nextRate, variant = RcButtonVariant.Control, size = RcButtonSize.Small, description = "Speed $rate")
        }
    } else if (player.hasFailed) {
        RcText("Audio unavailable. The text below is the same explanation.", RcTextRole.Ui, color = colors.textSoft)
    }
    player.board?.evaluation?.words?.takeIf { it.isNotEmpty() }?.let { RcText(it, RcTextRole.UiStrong, color = colors.text) }
    Column {
        player.explanation.segments.forEachIndexed { index, segment ->
            val isCurrent = player.board != null && player.segment == index
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = RcSize.touchTarget)
                    .background(if (isCurrent) colors.fill else Color.Transparent)
                    .selectable(isCurrent, role = Role.Button) { player.open(index) }
                    .padding(RcSpacing.s8),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            ) {
                RcText(NarrationPlayer.clock(segment.startTime), RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft)
                RcMoveProse(
                    segment.narration,
                    RcTextRole.Body,
                    Modifier.weight(1f).alignByBaseline(),
                    color = if (isCurrent || player.board == null) colors.text else colors.textSoft,
                )
            }
        }
    }
}

@Composable
private fun ColumnScope.Moves(model: CompareModel, compare: LegendComparison, side: LineSide, rows: List<ComparedRow>, lead: String) {
    val colors = RcTheme.colors
    RcMoveProse(lead, RcTextRole.Body, color = colors.text)
    val splitRow = compare.divergence?.let { (compare.startPly + it.ply) / 2 + 1 }
    Column(Modifier.testTag("compare-moves")) {
        Row(Modifier.padding(bottom = RcSpacing.s4).semantics { hideFromAccessibility() }) {
            Spacer(Modifier.widthIn(min = NumberWidth))
            Side.entries.forEach { color ->
                val who = if (color != compare.you) "" else if (side == LineSide.Yours) " · You" else " · ${compare.legend.name}"
                RcText("${color.label}$who", RcTextRole.Tag, Modifier.weight(1f).padding(start = RcSpacing.s8), color = colors.textSoft, maxLines = 1)
            }
        }
        rows.forEach { row ->
            val number = row.n.filter(Char::isDigit).toIntOrNull() ?: return@forEach
            if (number == splitRow) SplitLine()
            Row(verticalAlignment = Alignment.CenterVertically) {
                RcText(row.n, RcTextRole.MoveReview, Modifier.widthIn(min = NumberWidth), color = colors.textSoft)
                MoveCell(model, compare, side, number, Side.WHITE, row.w)
                MoveCell(model, compare, side, number, Side.BLACK, row.b)
            }
        }
    }
}

@Composable
private fun SplitLine() = Row(
    Modifier.padding(vertical = RcSpacing.s4),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    val rule = Modifier.weight(1f).heightIn(min = RcStroke.hairline).background(RcTheme.colors.border)
    Spacer(rule)
    RcText("Paths split here", RcTextRole.Tag, color = RcTheme.colors.textSoft)
    Spacer(rule)
}

@Composable
private fun RowScope.MoveCell(model: CompareModel, compare: LegendComparison, side: LineSide, number: Int, color: Side, san: String?) {
    if (san == null) return Spacer(Modifier.weight(1f))
    val position = (number - 1) * 2 + (if (color == Side.BLACK) 1 else 0) - compare.startPly + 1
    val isCurrent = model.side == side && model.position == position && !model.isNarrated
    val colors = RcTheme.colors
    Box(
        Modifier
            .weight(1f)
            .heightIn(min = RcSize.touchTarget)
            .background(if (isCurrent) colors.accentSelection else Color.Transparent)
            .selectable(isCurrent, role = Role.Button) { model.show(position, side) }
            .clearAndSetSemantics { contentDescription = "$number${if (color == Side.WHITE) "." else "…"}$san" }
            .padding(horizontal = RcSpacing.s8),
        contentAlignment = Alignment.CenterStart,
    ) {
        RcText(san, RcTextRole.Move, color = if (side == LineSide.Legend && color == compare.you) colors.sky500 else colors.text, maxLines = 1)
    }
}

private val NumberWidth = 44.dp

@Composable
private fun Footer(model: CompareModel) {
    val navigator = LocalNavigator.current
    RcReviewBar(
        RcAction("Practice from Here") { navigator.push(model.practice) },
        trailing = listOfNotNull(
            RcControl("Share Analysis", RcIcon.ShareReview) { navigator.push(AppRoute.ReviewShare(model.ref)) }.takeIf { model.canShare },
            RcControl("Another Legend Position", RcIcon.TabLearn) { navigator.push(AppRoute.Learn(LearnSection.Positions())) }
                .takeIf { model.hasMorePositions },
        ),
    )
}
