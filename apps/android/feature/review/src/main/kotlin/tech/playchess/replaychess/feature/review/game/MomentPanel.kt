package tech.playchess.replaychess.feature.review.game

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.chess.review.MomentPhase
import tech.playchess.replaychess.core.chess.review.PlanChoice
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonRow
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.CoachBlock
import tech.playchess.replaychess.feature.review.shared.NoteTone
import tech.playchess.replaychess.feature.review.shared.ReviewNote
import tech.playchess.replaychess.feature.review.shared.look
import tech.playchess.replaychess.feature.review.shared.text

/**
 * RV3, under the board: the coach's question, the person's plan, and after the answer what was better and why.
 *
 * @param onAsk null: the coach is not there for this person
 */
@Composable
internal fun MomentPanel(walk: MomentWalk, showsBank: Boolean, onAsk: (() -> Unit)?) {
    Header(walk)
    if (walk.run.phase.isAsking) Question(walk) else Answer(walk, showsBank, onAsk)
}

@Composable
private fun Header(walk: MomentWalk) {
    val colors = RcTheme.colors
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcOverline(walk.header, Modifier.weight(1f))
        Row(Modifier.clearAndSetSemantics { }, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            walk.moments.indices.forEach { index ->
                val isCurrent = index == walk.index
                val color = if (isCurrent) colors.accent else if (walk.isAnswered(index)) colors.textSoft else colors.borderStrong
                Box(Modifier.size(if (isCurrent) 28.dp else 18.dp, 3.dp).background(color))
            }
        }
    }
}

@Composable
private fun Question(walk: MomentWalk) {
    val colors = RcTheme.colors
    val run = walk.run
    CoachBlock(walk.moment.ask)
    run.triedText?.let { note ->
        ReviewNote(NoteTone.Bad, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            RcMoveProse(note, RcTextRole.ButtonSecondary, color = colors.text)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcText("Play your move on the board, or pick your plan", RcTextRole.Tag, color = colors.textSoft)
        FlowRow(
            Modifier.semantics { contentDescription = "What were you considering?" },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            PlanChoice.entries.forEach { plan -> RcChip(plan.label, run.plan == plan, { walk.pick(plan) }) }
        }
        run.plan?.let { walk.moment.plan[it.key] }?.let { text ->
            ReviewNote(NoteTone.Plain, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                RcMoveProse(text, RcTextRole.ButtonSecondary, color = colors.text)
            }
        }
    }
}

@Composable
private fun Answer(walk: MomentWalk, showsBank: Boolean, onAsk: (() -> Unit)?) {
    val run = walk.run
    val reduce = RcTheme.reduceMotion
    val pawnMoves = setOf(walk.moment.playedSan, walk.moment.bestSan)
    run.foundText?.let { note ->
        ReviewNote(NoteTone.Good, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            RcMoveProse(note, RcTextRole.ButtonSecondary, color = RcTheme.colors.text, pawnMoves = pawnMoves)
        }
    }
    if (walk.moment.why.isNotEmpty()) CoachBlock(walk.moment.why.text, pawnMoves = pawnMoves)
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        Fact(run.moment.grade.look, run.playedText, pawnMoves)
        Fact(RcMoveGrade.Best, ReviewCopy.best(run), pawnMoves)
    }
    if (run.phase == MomentPhase.LINE) LineText(walk)
    RcButtonRow(equal = false) {
        val isOver = run.phase == MomentPhase.LINE && !run.isLinePlaying
        RcButton(
            if (isOver) "Replay Line" else "Show Line",
            { walk.showLine(skipToEnd = reduce) },
            variant = RcButtonVariant.Secondary,
            icon = RcIcon.PlayMoves,
            enabled = run.line.isNotEmpty(),
        )
        if (onAsk != null) RcButton("Ask About This Move", onAsk, variant = RcButtonVariant.Secondary, icon = RcIcon.AskCoach)
    }
    if (showsBank) RcCheckbox("Add this position to my Mistake Bank", walk.isInBank, walk::keep)
}

@Composable
private fun Fact(grade: RcMoveGrade, text: String, pawnMoves: Set<String>) = Row(
    Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) {
    RcGradeBadge(grade, Modifier.padding(top = 1.dp), description = null)
    RcMoveProse(text, RcTextRole.ButtonSecondary, Modifier.weight(1f), RcTheme.colors.text, pawnMoves)
}

/** The engine's line: what was played on the board in full colour, the rest soft. */
@Composable
private fun LineText(walk: MomentWalk) {
    val colors = RcTheme.colors
    val moves = walk.run.line.map { it.san }
    val played = walk.run.linePlies
    RcText(
        buildAnnotatedString {
            moves.forEachIndexed { index, san ->
                if (index > 0) append(" ")
                withStyle(SpanStyle(color = if (index < played) colors.text else colors.textMuted)) { append(san) }
            }
        },
        RcTextRole.Move,
        Modifier.clearAndSetSemantics { contentDescription = "Best line: ${moves.joinToString(" ")}" },
    )
}
