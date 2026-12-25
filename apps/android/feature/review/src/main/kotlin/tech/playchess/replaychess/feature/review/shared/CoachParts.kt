package tech.playchess.replaychess.feature.review.shared

import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.board.game.RcCoachMark
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.data.model.CheckedSentence
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The coach's paragraph beside the "C".
 *
 * @param isWriting a better text is on its way
 */
@Composable
internal fun CoachBlock(
    text: String,
    modifier: Modifier = Modifier,
    isVerified: Boolean = false,
    isWriting: Boolean = false,
    pawnMoves: Set<String> = emptySet(),
) {
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        RcCoachMark()
        Column(
            // The first line stands in the middle of the mark.
            Modifier.weight(1f).padding(top = RcSpacing.s2),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
        ) {
            Crossfade(text, animationSpec = RcMotion.fade.spec(RcTheme.reduceMotion), label = "coach") { shown ->
                RcMoveProse(shown, RcTextRole.Body, color = RcTheme.colors.text, pawnMoves = pawnMoves)
            }
            if (isVerified) Verified() else if (isWriting) RcText("The coach is writing…", RcTextRole.Tag, color = RcTheme.colors.textSoft)
        }
    }
}

internal val List<CheckedSentence>.text: String get() = joinToString(" ") { it.t }

/** Every move in the text was checked with the engine. */
@Composable
internal fun Verified(modifier: Modifier = Modifier) = Row(
    modifier,
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
    verticalAlignment = Alignment.CenterVertically,
) {
    RcIconImage(RcIcon.Selected, size = RcSize.iconTag, weight = RcIconWeight.Bold, tint = RcTheme.colors.good)
    RcText("Verified", RcTextRole.Tag, color = RcTheme.colors.good)
}

internal enum class NoteTone { Plain, Good, Bad }

/** A box with a sentence: good, bad or plain, in the colours of the review. */
@Composable
internal fun ReviewNote(tone: NoteTone, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val colors = RcTheme.colors
    val (fill, line) = when (tone) {
        NoteTone.Plain -> colors.fill to colors.border
        NoteTone.Good -> colors.reviewGoodFill to colors.reviewGoodBorder
        NoteTone.Bad -> colors.reviewBadFill to colors.reviewBadBorder
    }
    Column(
        modifier
            .fillMaxWidth()
            .background(fill)
            .border(RcStroke.hairline, line)
            .padding(horizontal = RcSpacing.s12, vertical = RcSpacing.sheetGap),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        content = content,
    )
}
