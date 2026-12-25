package tech.playchess.replaychess.feature.coach

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import tech.playchess.replaychess.core.board.game.RcCoachMark
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.rcMoveProse
import tech.playchess.replaychess.core.chess.game.MoveProse
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** What the buttons under an answer do. Null: the button is not there. */
internal class TurnActions(
    val drawing: Drawing? = null,
    val listen: Listen? = null,
    val copy: () -> Unit,
    val report: () -> Unit,
    val retry: (() -> Unit)? = null,
) {
    class Drawing(val label: String, val icon: RcIcon, val run: () -> Unit)

    class Listen(val isReading: Boolean, val toggle: () -> Unit)
}

/** A question on the right, its answer on the left. */
@Composable
internal fun CoachTurnView(turn: CoachTurn, actions: TurnActions, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
        if (turn.question != null) {
            Box(Modifier.fillMaxWidth().padding(start = RcSpacing.s48), Alignment.CenterEnd) {
                RcMoveProse(
                    turn.question,
                    RcTextRole.Body,
                    Modifier
                        .border(RcStroke.hairline, RcTheme.colors.borderStrong)
                        .padding(horizontal = RcSpacing.s12, vertical = RcSpacing.s8)
                        .clearAndSetSemantics { contentDescription = "You asked: ${turn.question}" },
                    color = RcTheme.colors.text,
                )
            }
        }
        if (turn.answer != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
                RcCoachMark()
                Answer(turn.answer, actions, Modifier.weight(1f).padding(top = RcSpacing.s2))
            }
        }
    }
}

@Composable
private fun Answer(answer: CoachAnswer, actions: TurnActions, modifier: Modifier) = Column(modifier, Arrangement.spacedBy(RcSpacing.s8)) {
    if (answer.isReplay && answer.sentences.isNotEmpty()) Caption("Same answer as before")
    if (answer.sentences.isNotEmpty()) Sentences(answer.sentences)
    when (val state = answer.state) {
        is CoachAnswer.State.Thinking -> Working(state.label ?: "Thinking…")
        CoachAnswer.State.Writing -> Working("Writing…")
        CoachAnswer.State.Rechecking -> Working("Re-checking the answer")
        is CoachAnswer.State.Fallback -> EngineInstead(state.fallback)
        is CoachAnswer.State.Failed -> RcText(state.note, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
        CoachAnswer.State.Complete -> if (answer.isVerified) Verified()
        CoachAnswer.State.Stopped -> Caption("Stopped")
    }
    if (!answer.isWorking) Buttons(answer, actions)
}

/** One paragraph, its moves in mono. What was checked about them is told to TalkBack. A new sentence comes in softly. */
@Composable
private fun Sentences(sentences: List<CoachAnswer.Sentence>) {
    val checks = sentences.flatMap { it.checks }.map { it.san }
    val pawns = checks.map(MoveProse::bare).filter { it.length == 2 }.toSet()
    val color = RcTheme.colors.text
    val prose = rcMoveProse(sentences.joinToString(" ") { it.text }, RcTextRole.Body, pawns)
    val before = remember { intArrayOf(sentences.size) }
    val alpha = remember(sentences.size) { Animatable(if (sentences.size > before[0]) 0f else 1f) }
    val fade = RcMotion.coachSentence.spec<Float>(RcTheme.reduceMotion)
    LaunchedEffect(alpha) {
        before[0] = sentences.size
        alpha.animateTo(1f, fade)
    }
    SelectionContainer {
        RcText(
            if (alpha.value == 1f) prose else prose.fadedFrom(prose.length - sentences.last().text.length, color.copy(alpha = alpha.value)),
            RcTextRole.Body,
            Modifier.semantics { if (checks.isNotEmpty()) stateDescription = "Checked moves: " + checks.distinct().joinToString(", ") },
            color = color,
        )
    }
}

private fun AnnotatedString.fadedFrom(start: Int, color: Color): AnnotatedString {
    val whole = this
    return buildAnnotatedString {
        append(whole)
        addStyle(SpanStyle(color = color), start.coerceAtLeast(0), whole.length)
    }
}

@Composable
private fun EngineInstead(fallback: CoachFallback) {
    val (text, reason) = CoachText.fallback(fallback.text)
    RcMoveProse(text, RcTextRole.Body, color = RcTheme.colors.text)
    fallback.engineLine?.takeIf { line -> line.san.firstOrNull()?.let { it !in text } == true }?.let {
        RcText(CoachText.line(it), RcTextRole.Move, color = RcTheme.colors.text)
    }
    if (reason != null) RcText(reason, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Working(label: String) = Row(
    Modifier.heightIn(min = RcSize.avatarXS - RcSpacing.s4).semantics(mergeDescendants = true) { },
    Arrangement.spacedBy(RcSpacing.s8),
    Alignment.CenterVertically,
) {
    RcSpinner(color = RcTheme.colors.textSoft)
    RcText(label, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Caption(text: String) = RcText(text, RcTextRole.Tag, color = RcTheme.colors.textSoft)

@Composable
private fun Verified() = Row(
    Modifier.clearAndSetSemantics { contentDescription = "Checked with the engine" },
    Arrangement.spacedBy(RcSpacing.s4),
    Alignment.CenterVertically,
) {
    RcIconImage(RcIcon.Selected, size = RcSize.iconTag, weight = RcIconWeight.Bold, tint = RcTheme.colors.good)
    RcText("Verified", RcTextRole.Tag, color = RcTheme.colors.good)
}

@Composable
private fun Buttons(answer: CoachAnswer, actions: TurnActions) = FlowRow(
    // A box stands under the text above it; so does the drawing of an icon, whose box is not to be seen.
    if (actions.retry == null && actions.drawing == null) Modifier.offset(x = -RcSpacing.buttonPaddingControl) else Modifier,
    Arrangement.spacedBy(RcSpacing.s4),
    Arrangement.spacedBy(RcSpacing.s4),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    if (actions.retry != null) {
        RcButton("Try Again", actions.retry, variant = RcButtonVariant.Control, size = RcButtonSize.Small, icon = RcIcon.Retry)
    }
    if (actions.drawing != null) {
        RcButton(actions.drawing.label, actions.drawing.run, variant = RcButtonVariant.Control, size = RcButtonSize.Small, icon = actions.drawing.icon)
    }
    if (answer.sentences.isNotEmpty()) {
        if (actions.listen != null) {
            val isReading = actions.listen.isReading
            RcIconButton(
                if (isReading) RcIcon.Stop else RcIcon.Listen,
                if (isReading) "Stop Reading" else "Listen",
                small = true,
                onClick = actions.listen.toggle,
            )
        }
        RcIconButton(RcIcon.Copy, "Copy Answer", small = true, onClick = actions.copy)
    }
    if (answer.ref != null) RcIconButton(RcIcon.Report, "Report This Answer", Modifier.testTag("report-answer"), small = true, onClick = actions.report)
}
