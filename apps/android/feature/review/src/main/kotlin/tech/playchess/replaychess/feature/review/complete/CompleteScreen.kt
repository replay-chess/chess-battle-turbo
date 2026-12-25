package tech.playchess.replaychess.feature.review.complete

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.chess.review.MoveGrade
import tech.playchess.replaychess.core.chess.review.ReviewText
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.CompleteMoment
import tech.playchess.replaychess.core.data.model.ReviewComplete
import tech.playchess.replaychess.core.data.model.StandoutMove
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcStatTile
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.ReviewPage
import tech.playchess.replaychess.feature.review.shared.ReviewWindow
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.grade
import tech.playchess.replaychess.feature.review.shared.isLargeText
import tech.playchess.replaychess.feature.review.shared.look

/** RV5: the end of a review, and what to do with it. */
@Composable
internal fun CompleteScreen(route: AppRoute.ReviewComplete) = CompleteScreen(hiltViewModel<CompleteModel, CompleteModel.Factory> { it.create(route.ref) })

@Composable
internal fun CompleteScreen(model: CompleteModel) {
    val navigator = LocalNavigator.current
    LifecycleResumeEffect(model) {
        model.load()
        onPauseOrDispose { }
    }
    val phase = model.phase
    val isFinished = (phase as? CompleteModel.Phase.Ready)?.text?.state == CompleteText.State.Done
    LaunchedEffect(isFinished) {
        if (!isFinished) return@LaunchedEffect
        // The person sees the result first. The shell knows whether the question about notifications comes at all.
        delay(QUESTION_AFTER_MILLIS)
        navigator.present(AppRoute.NotificationPrompt(NotificationEntry.ReviewComplete))
    }
    ReviewWindow((phase as? CompleteModel.Phase.Ready)?.let { ReviewText.title(it.page.header.opponentName) } ?: "Review") {
        when (phase) {
            CompleteModel.Phase.Loading -> CompleteSkeleton()
            is CompleteModel.Phase.Ready -> ReviewPage(primary(phase.text.primary, model, navigator)) { Content(phase.page, phase.text, model) }
            CompleteModel.Phase.NotDone -> StagePage {
                RcEmptyState(
                    "The Analysis Isn’t Ready Yet",
                    "Come back when every move is graded.",
                    icon = RcIcon.TabReview,
                    action = RcAction("Open the Review") { navigator.replace(AppRoute.Review(model.ref)) },
                )
            }
            CompleteModel.Phase.Missing -> StagePage {
                RcEmptyState(
                    "We Couldn’t Find That Review",
                    "The link may be wrong, or this game isn’t one of yours.",
                    art = RcArt.Error404,
                    action = RcAction("Back to My Games") { navigator.switchTab(AppTab.Review) },
                )
            }
            is CompleteModel.Phase.Locked -> StagePage { MembersOnly(phase.reason, Modifier.padding(RcSpacing.screenMargin)) }
            is CompleteModel.Phase.Failed -> StagePage {
                val isOffline = phase.error.isConnectionProblem
                if (isOffline) OnReconnect(model::retry)
                RcErrorState(
                    "Couldn’t Load This Page",
                    "Your review is saved.",
                    art = if (isOffline) RcArt.Offline else RcArt.Error500,
                    icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                    action = RcAction("Try Again", onClick = model::retry),
                )
            }
        }
    }
}

private const val QUESTION_AFTER_MILLIS = 1_500L

private fun primary(primary: CompleteText.Primary, model: CompleteModel, navigator: Navigator): RcAction = when (primary) {
    is CompleteText.Primary.Drill -> RcAction(primary.label) {
        val reason = model.lockedReason
        if (reason != null) navigator.showPaywall(reason) else navigator.push(AppRoute.TrainSession(SessionStart.Game(model.ref)))
    }
    CompleteText.Primary.Home -> RcAction(primary.label) { navigator.switchTab(AppTab.Home) }
    CompleteText.Primary.PlayAgain -> RcAction(primary.label, RcIcon.TabPlay) { navigator.switchTab(AppTab.Play) }
}

@Composable
private fun ColumnScope.Content(page: ReviewComplete, text: CompleteText, model: CompleteModel) {
    val colors = RcTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcOverline(page.header.eyebrow, heading = false)
            RcText(text.title, RcTextRole.Title, Modifier.semantics { heading() }, color = colors.text)
            RcMoveProse(text.lead, RcTextRole.BodyLarge, color = colors.textSoft)
        }
        Tiles(text.tiles)
        Ways(page, text, model)
        if (page.moments.isNotEmpty()) {
            Section("The moments") {
                val navigator = LocalNavigator.current
                page.moments.forEachIndexed { index, moment ->
                    Moment(moment, isLast = index == page.moments.lastIndex) { navigator.replace(AppRoute.Review(model.ref, moment = index)) }
                }
            }
        } else if (page.standouts.isNotEmpty()) {
            Section("Your best moves") { page.standouts.forEachIndexed { index, move -> Standout(move, isLast = index == page.standouts.lastIndex) } }
        }
        text.footnote?.let { RcText(it, RcTextRole.Ui, color = colors.textSoft) }
    }
}

@Composable
private fun Tiles(tiles: List<CompleteText.Tile>) {
    val tile = @Composable { it: CompleteText.Tile, modifier: Modifier ->
        RcStatTile(it.value, it.label, modifier, description = if (it.value == CompleteText.YES) it.label else null)
    }
    if (isLargeText()) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { tiles.forEach { tile(it, Modifier.fillMaxWidth()) } }
    } else {
        Row(Modifier.height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            tiles.forEach { tile(it, Modifier.weight(1f).fillMaxHeight()) }
        }
    }
}

private data class Way(val label: String, val icon: RcIcon, val onClick: () -> Unit)

@Composable
private fun Ways(page: ReviewComplete, text: CompleteText, model: CompleteModel) {
    val navigator = LocalNavigator.current
    val review = { moment: Int -> navigator.replace(AppRoute.Review(model.ref, moment = moment)) }
    val ways = buildList {
        text.open?.let { open -> add(Way(CompleteText.finishRow(open.count), RcIcon.Forward) { review(open.index) }) }
        if (model.hasCoach) {
            add(
                Way("Ask the Coach About This Game", RcIcon.AskCoach) {
                    navigator.push(AppRoute.ReviewCoach(model.ref, ply = page.moments.firstOrNull()?.ply, source = "complete"))
                },
            )
        }
        if (page.shareEnabled && model.canShare) add(Way("Share Analysis", RcIcon.ShareReview) { navigator.push(AppRoute.ReviewShare(model.ref)) })
        if (page.moments.isNotEmpty()) add(Way("Review Again", RcIcon.Retry) { review(0) })
        add(Way("Back to My Games", RcIcon.TabReview) { navigator.switchTab(AppTab.Review) })
    }
    Framed { ways.forEachIndexed { index, way -> RcSettingsRow(way.label, way.onClick, icon = way.icon, last = index == ways.lastIndex) } }
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline(title)
    Framed(content)
}

@Composable
private fun Framed(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border),
    content = content,
)

@Composable
private fun Moment(moment: CompleteMoment, isLast: Boolean, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val pawnMoves = setOf(moment.playedSan, moment.bestSan)
    PlayedMove(
        moment.fenAfter,
        moment.judgement.grade,
        Modifier.clickable(onClickLabel = "Open this moment", role = Role.Button, onClick = onClick),
        isLast,
    ) {
        RcMoveProse(CompleteText.played(moment), RcTextRole.Button, color = colors.text, pawnMoves = pawnMoves)
        moment.why0?.let { RcMoveProse(it, RcTextRole.Ui, color = colors.textSoft, pawnMoves = pawnMoves) }
        FlowRow(
            Modifier.fillMaxWidth().padding(top = RcSpacing.s2),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            RcText(CompleteText.result(moment), RcTextRole.Ui, color = colors.textSoft)
            moment.inBank?.let { RcTag(if (it) "Added" else "Not added", tone = if (it) RcTone.Good else RcTone.Neutral) }
        }
    }
}

@Composable
private fun Standout(move: StandoutMove, isLast: Boolean) = PlayedMove(move.fenAfter, move.judgement.grade, Modifier, isLast) {
    RcText(move.moveLabel + move.san, RcTextRole.Move, color = RcTheme.colors.text)
    RcMoveProse(move.caption, RcTextRole.Ui, color = RcTheme.colors.textSoft, pawnMoves = setOf(move.san))
}

/** A small board after the move, seen by the person who made it, and words beside it. */
@Composable
private fun PlayedMove(fen: String, grade: MoveGrade?, modifier: Modifier, isLast: Boolean, content: @Composable ColumnScope.() -> Unit) {
    val picture = @Composable {
        Box(Modifier.clearAndSetSemantics { }) {
            RcMiniBoard(fen, "", orientation = if (" w " in fen) Side.BLACK else Side.WHITE)
            if (grade != null) RcGradeBadge(grade.look, Modifier.align(Alignment.TopEnd).offset(8.dp, (-8).dp), description = null)
        }
    }
    val words = @Composable { place: Modifier -> Column(place, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4), content = content) }
    val box = Modifier
        .fillMaxWidth()
        .rcEdges(RcTheme.colors.borderSubtle, bottom = !isLast)
        .then(modifier)
        .semantics(mergeDescendants = true) { }
        .padding(RcSpacing.s12)
    if (isLargeText()) {
        Column(box, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            picture()
            words(Modifier.fillMaxWidth())
        }
    } else {
        Row(box, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            picture()
            words(Modifier.weight(1f))
        }
    }
}

@Composable
private fun ColumnScope.CompleteSkeleton() = ReviewPage {
    RcSkeletonRegion(label = "Loading…") {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcSkeleton(Modifier.size(180.dp, 10.dp))
                RcSkeleton(Modifier.size(220.dp, 28.dp))
                RcSkeleton(Modifier.fillMaxWidth().height(14.dp))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { repeat(3) { RcSkeleton(Modifier.weight(1f).height(72.dp)) } }
            RcSkeleton(Modifier.fillMaxWidth().height(208.dp))
            RcSkeleton(Modifier.fillMaxWidth().height(96.dp))
        }
    }
}
