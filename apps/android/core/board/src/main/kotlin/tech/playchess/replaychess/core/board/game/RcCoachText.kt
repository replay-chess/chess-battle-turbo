package tech.playchess.replaychess.core.board.game

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import tech.playchess.replaychess.core.chess.game.MoveProse
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.util.Locale

/** The coach's mark beside a paragraph: a "C" on the accent. */
@Composable
fun RcCoachMark(modifier: Modifier = Modifier, size: Dp = RcSize.avatarXS) {
    val letter = RcTheme.type.style(RcTextRole.TagMedium).copy(fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
    Box(
        modifier.size(size).background(RcTheme.colors.accent, CircleShape).clearAndSetSemantics { },
        contentAlignment = Alignment.Center,
    ) {
        RcText(
            buildAnnotatedString { withStyle(letter.toSpanStyle()) { append("C") } },
            RcTextRole.TagMedium,
            color = RcTheme.colors.onAccent,
            maxLines = 1,
        )
    }
}

/**
 * Words with their chess moves in the mono face: "The game was decided by 21.Bxc6."
 *
 * @param pawnMoves moves like "b3" that are moves in this text, and not squares
 */
@Composable
fun RcMoveProse(
    text: String,
    role: RcTextRole,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
    pawnMoves: Set<String> = emptySet(),
) = RcText(rcMoveProse(text, role, pawnMoves), role, modifier, color = color)

/** The same text for joining with others in one paragraph. */
@Composable
fun rcMoveProse(text: String, role: RcTextRole, pawnMoves: Set<String> = emptySet()): AnnotatedString {
    val words = RcTheme.type.style(role)
    val mono = RcTheme.type.style(RcTextRole.Move)
    return remember(text, pawnMoves, words, mono) { moveProse(text, pawnMoves, words, mono) }
}

private fun moveProse(text: String, pawnMoves: Set<String>, words: TextStyle, mono: TextStyle) = buildAnnotatedString {
    // A little smaller: the mono face looks larger than the text around it.
    val move = SpanStyle(fontFamily = mono.fontFamily, fontSize = words.fontSize * MONO_SCALE, letterSpacing = 0.sp)
    MoveProse.parts(text, pawnMoves).forEach { part -> if (part.san == null) append(part.text) else withStyle(move) { append(part.text) } }
}

/** A label in capitals whose moves keep their letters: "AFTER 18…Bg3 · VS TAL_FAN_77". "BG3" would be no move. */
@Composable
fun RcMoveOverline(text: String, modifier: Modifier = Modifier, color: Color = RcTheme.colors.textSoft, maxLines: Int = Int.MAX_VALUE) {
    val shown = remember(text) {
        AnnotatedString(MoveProse.parts(text).joinToString("") { if (it.san == null) it.text.uppercase(Locale.ROOT) else it.text })
    }
    RcText(shown, RcTextRole.Overline, modifier.clearAndSetSemantics { contentDescription = text }, color = color, maxLines = maxLines)
}

private const val MONO_SCALE = 0.94f
