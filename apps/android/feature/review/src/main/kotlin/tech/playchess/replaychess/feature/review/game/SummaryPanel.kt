package tech.playchess.replaychess.feature.review.game

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.rcMoveProse
import tech.playchess.replaychess.core.chess.review.AnalysisState
import tech.playchess.replaychess.core.chess.review.GameGrades
import tech.playchess.replaychess.core.chess.review.ReviewText
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.ReviewContent
import tech.playchess.replaychess.core.data.model.ReviewTextStatus
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.designsystem.chart.RcEvalGraph
import tech.playchess.replaychess.core.designsystem.chart.RcGraphTick
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.CoachBlock
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.NoteTone
import tech.playchess.replaychess.feature.review.shared.ReviewNote
import tech.playchess.replaychess.feature.review.shared.look
import tech.playchess.replaychess.feature.review.shared.text

/** Under the board outside the key moments: how far the analysis is, or what the coach says about the game. */
@Composable
internal fun SummaryPanel(model: ReviewModel, isWide: Boolean, isCompact: Boolean) {
    val review = model.review ?: return
    val stage = model.stage ?: return
    if (model.isStale) {
        OnReconnect(model::tryAgain)
        RcBanner(ReviewCopy.STALE, tone = RcBannerTone.Warn, actionLabel = "Try Again", onAction = model::tryAgain)
    }
    if (stage != Stage.Done) {
        AnalysisCard(model, stage, showsNote = !isCompact)
        MoveLineText(model)
        Graph(model)
        return
    }
    Facts(review)
    review.review?.let { content ->
        if (content.summary.isNotEmpty()) {
            // The mark is for text that a model wrote and the checker proved, never for the template.
            val isChecked = (content.textStatus == ReviewTextStatus.Ready || content.textStatus == ReviewTextStatus.Fallback) && content.summary.all { it.v }
            CoachBlock(
                content.summary.text,
                isVerified = isChecked,
                isWriting = model.has("review-llm-text") && content.textStatus == ReviewTextStatus.Template && content.textJobQueued,
            )
        }
        Outcome(model, review, content)
    }
    Graph(model)
    MoveLineText(model)
    if (isWide) {
        Counts(review)
        review.review?.phaseLine?.takeIf(String::isNotEmpty)?.let { RcText(it, RcTextRole.Ui, color = RcTheme.colors.textSoft) }
    }
}

/** "Accuracy 78 · opp 85" over "RAPID 10+0 · C59 …" */
@Composable
private fun Facts(review: Review) = Column(
    Modifier.semantics(mergeDescendants = true) { },
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
) {
    val accuracy = review.analysis?.accuracy
    ReviewText.accuracy(AnalysisState.DONE, accuracy?.get(review.you), accuracy?.get(review.you.opposite))?.let { text ->
        RcText(buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(text) } }, RcTextRole.MoveReview, color = RcTheme.colors.text)
    }
    RcText(ReviewCopy.meta(review.game), RcTextRole.Overline, color = RcTheme.colors.textSoft)
}

@Composable
private fun Outcome(model: ReviewModel, review: Review, content: ReviewContent) {
    if (content.isClean) {
        ReviewNote(NoteTone.Good) {
            Row(Modifier.semantics(mergeDescendants = true) { }, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                RcIconImage(RcIcon.Selected, Modifier.padding(top = 2.dp), tint = RcTheme.colors.good)
                RcMoveProse(ReviewCopy.cleanNote(review), RcTextRole.ButtonSecondary, Modifier.weight(1f), RcTheme.colors.text)
            }
        }
    } else if (model.moments.isEmpty()) {
        ReviewNote(NoteTone.Plain) { RcText(ReviewCopy.NO_MOMENTS, RcTextRole.ButtonSecondary, color = RcTheme.colors.text) }
    }
}

@Composable
private fun Graph(model: ReviewModel) {
    val grades = model.grades ?: return
    val plies = grades.plies?.takeIf { it.graded > 0 } ?: return
    val you = model.review?.you ?: return
    val line = grades.line
    val shares = remember(grades, you) { (0..plies.graded).map { grades.evalAt(it)?.from(you)?.winPercent?.toFloat() ?: 50f } }
    val ticks = remember(grades, you) {
        line.moves.indices.filter { line.sideAt(it) == you }.mapNotNull { ply ->
            grades.gradeAt(ply)?.look?.takeIf { it in RcGraphTick.Grades }?.let { RcGraphTick(ply, it) }
        }
    }
    RcEvalGraph(
        shares,
        plies.total,
        ticks,
        onPly = model::show,
        currentPly = model.ply,
        valueText = { ply -> if (ply in line.moves.indices) "${line.textAt(ply)}, ${grades.gradeAt(ply)?.label ?: "Not graded"}" else "Start position" },
    )
}

@Composable
private fun MoveLineText(model: ReviewModel) {
    val colors = RcTheme.colors
    val line = model.moveLine ?: return RcText("Start position", RcTextRole.ButtonSecondary, color = colors.textSoft)
    val move = rcMoveProse(line.move, RcTextRole.ButtonSecondary, setOf(line.move))
    val reason = line.reason?.let { rcMoveProse(it, RcTextRole.ButtonSecondary) }
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        line.grade?.let { RcGradeBadge(it.look, Modifier.padding(top = 1.dp), description = null) }
        RcText(
            buildAnnotatedString {
                append(move)
                append(" · ${line.label} ")
                if (reason != null) withStyle(SpanStyle(color = colors.textSoft)) { append(reason) }
            },
            RcTextRole.ButtonSecondary,
            Modifier.weight(1f),
            color = colors.text,
        )
    }
}

/** How many moves of each grade, beside the board of a tablet. */
@Composable
private fun Counts(review: Review) {
    val counts = review.analysis?.counts ?: return
    val rows = remember(review) { GameGrades.counts(counts[review.you], counts[review.you.opposite]) }
    val colors = RcTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
        Row(Modifier.fillMaxWidth()) {
            RcText("Move", RcTextRole.Tag, Modifier.weight(1f), color = colors.textSoft)
            RcText("You", RcTextRole.Tag, Modifier.width(CountWidth), color = colors.textSoft, textAlign = TextAlign.End)
            RcText("Opp", RcTextRole.Tag, Modifier.width(CountWidth), color = colors.textSoft, textAlign = TextAlign.End)
        }
        rows.forEach { row ->
            Row(
                Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "${row.grade.label}: you ${row.you}, opponent ${row.opponent}" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcGradeBadge(row.grade.look, description = null)
                RcText(row.grade.label, RcTextRole.Ui, Modifier.weight(1f).padding(start = RcSpacing.s8), color = colors.text)
                RcText("${row.you}", RcTextRole.MoveReview, Modifier.width(CountWidth), color = colors.text, textAlign = TextAlign.End)
                RcText("${row.opponent}", RcTextRole.MoveReview, Modifier.width(CountWidth), color = colors.text, textAlign = TextAlign.End)
            }
        }
    }
}

private val CountWidth = 48.dp

/** RV4: waiting, analysing, failed, too short. */
@Composable
private fun AnalysisCard(model: ReviewModel, stage: Stage, showsNote: Boolean) {
    when (stage) {
        is Stage.Queued -> Working(model, ReviewText.queued(stage.etaSec?.toDouble()), percent = null, showsNote)
        Stage.Running -> Working(model, ReviewText.running(model.progress), model.progress.percent, showsNote)
        is Stage.Writing -> Working(model, ReviewText.writing(stage.step), model.progress.percent, showsNote)
        is Stage.Failed -> Failed(model, stage)
        Stage.Skipped -> ReviewNote(NoteTone.Plain) { RcText(ReviewText.TOO_SHORT, RcTextRole.ButtonSecondary, color = RcTheme.colors.text) }
        Stage.NotReviewed -> MembersOnly(model.lockedReason)
        Stage.Done -> Unit
    }
}

@Composable
private fun Working(model: ReviewModel, label: String, percent: Int?, showsNote: Boolean) {
    val colors = RcTheme.colors
    ReviewNote(NoteTone.Plain, Modifier.semantics(mergeDescendants = true) { }) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RcSpinner(color = colors.text)
            RcText(label, RcTextRole.UiStrong, Modifier.weight(1f), color = colors.text)
            if (percent != null) RcText("$percent%", RcTextRole.MoveReview, color = colors.textSoft)
        }
        if (percent != null) RcProgressBar(percent / 100f, "Analysis")
        val analysis = model.review?.analysis
        RcText(ReviewText.engine(analysis?.engineLabel.orEmpty(), analysis?.depthLabel.orEmpty()), RcTextRole.Tag, color = colors.textSoft)
        if (showsNote) RcText(ReviewCopy.ANALYSING, RcTextRole.Ui, color = colors.textSoft)
    }
}

@Composable
private fun Failed(model: ReviewModel, stage: Stage.Failed) {
    val colors = RcTheme.colors
    val line = model.line ?: return
    ReviewNote(NoteTone.Bad, Modifier.semantics(mergeDescendants = true) { }) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RcIconImage(RcIcon.FieldError, size = RcSize.iconControl, tint = colors.bad)
            RcText("Couldn’t finish analysis", RcTextRole.Button, Modifier.weight(1f), color = colors.bad)
        }
        RcText(
            when {
                !stage.retryable -> ReviewCopy.FAILED_FOR_GOOD
                stage.failedAtPly == null -> ReviewCopy.NOT_STARTED
                else -> ReviewText.failed(line.startPly, line.size, stage.failedAtPly)
            },
            RcTextRole.Ui,
            color = colors.text,
        )
        if (stage.retryable && stage.retryAt != null) {
            val clock = LocalAppServices.current.clock
            var now by remember { mutableLongStateOf(clock.nowMillis()) }
            LaunchedEffect(stage.retryAt) {
                while (now < stage.retryAt) {
                    delay(1_000)
                    now = clock.nowMillis()
                }
            }
            RcText(ReviewText.retrying(stage.retryAt, now), RcTextRole.MoveReview, color = colors.textSoft)
        }
    }
}
