package tech.playchess.replaychess.core.board.game

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.roundToInt

enum class RcEvalBarStyle {
    /** 96 by 8, in the bar of the opponent. */
    Phone,

    /** 14 wide, beside the board and as tall as it. */
    Tablet,
}

/**
 * Who stands better.
 *
 * @param whiteShare White's winning chance, 0 to 100. Null while the position has no grade: the bar stands at the half
 * @param orientation whose side is at the bottom of the board
 * @param score "+0.8", "−1.3", "M3" from the viewer's side: beside the bar on a phone, spoken on both
 */
@Composable
fun RcEvalBar(
    whiteShare: Float?,
    orientation: Side,
    modifier: Modifier = Modifier,
    score: String? = null,
    style: RcEvalBarStyle = RcEvalBarStyle.Phone,
) {
    val share = animateFloatAsState((whiteShare ?: 50f).coerceIn(0f, 100f) / 100f, RcMotion.evalBar.spec(RcTheme.reduceMotion), label = "eval")
    val colors = RcTheme.colors
    val isDark = colors.isDark
    val described = modifier.clearAndSetSemantics {
        contentDescription = when {
            whiteShare == null -> "Evaluation not graded yet"
            score != null -> "Evaluation $score"
            else -> "Evaluation, White ${whiteShare.coerceIn(0f, 100f).roundToInt()} percent"
        }
    }
    when (style) {
        RcEvalBarStyle.Phone -> Row(
            described,
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (score != null) RcText(score, RcTextRole.Rating, color = colors.textSoft, maxLines = 1, softWrap = false)
            Spacer(
                Modifier.size(RcBoardTokens.evalBarWidth.dp, RcBoardTokens.evalBarHeight.dp).drawBehind {
                    drawRect(RcBoardTokens.evalTrack.resolve(isDark))
                    // White's share from the left for White, from the right for Black.
                    val width = (size.width * share.value).roundToInt().toFloat()
                    val left = if (orientation == Side.WHITE) 0f else size.width - width
                    drawRect(RcBoardTokens.evalWhitePhone.resolve(isDark), Offset(left, 0f), Size(width, size.height))
                },
            )
        }
        RcEvalBarStyle.Tablet -> Spacer(
            described
                .width(RcBoardTokens.evalBarTablet.dp)
                .fillMaxHeight()
                .drawBehind {
                    drawRect(RcBoardTokens.evalTrack.resolve(isDark))
                    val height = (size.height * share.value).roundToInt().toFloat()
                    val top = if (orientation == Side.WHITE) size.height - height else 0f
                    drawRect(RcBoardTokens.evalWhiteTablet.resolve(isDark), Offset(0f, top), Size(size.width, height))
                    val line = RcStroke.hairline.toPx().roundToInt().toFloat()
                    val middle = ((size.height - line) / 2).roundToInt().toFloat()
                    drawRect(RcBoardTokens.evalMidline.resolve(isDark), Offset(0f, middle), Size(size.width, line))
                }
                .border(RcStroke.hairline, colors.borderStrong),
        )
    }
}
