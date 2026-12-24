package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcEndBadge
import tech.playchess.replaychess.core.designsystem.generated.RcMono
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The badge of a move grade: the picture, or a disc with its glyph for the one grade without a picture. Never during a live
 * game. Sizes: `RcBoardTokens.badgeStrip`, `badgeList`, `badgeTable`.
 *
 * @param description null: the text next to it already says it
 */
@Composable
fun RcGradeBadge(
    grade: RcMoveGrade,
    modifier: Modifier = Modifier,
    size: Dp = RcBoardTokens.badgeList.dp,
    description: String? = grade.label,
) {
    if (grade.badge != 0) {
        Image(painterResource(grade.badge), description, modifier.size(size))
        return
    }
    val isDark = RcTheme.colors.isDark
    val edge = RcBoardTokens.badgeEdge.resolve(isDark)
    val innerEdge = RcBoardTokens.badgeInnerEdge.resolve(isDark)
    Box(
        modifier
            .clearAndSetSemantics {
                if (description != null) {
                    contentDescription = description
                    role = Role.Image
                }
            }
            .size(size)
            .drawBehind {
                // The disc of the pictures: 18 of 19 units, at the top, with an edge of half a unit below it.
                val unit = this.size.minDimension / 19
                val radius = unit * 9
                val middle = Offset(center.x, radius)
                drawCircle(edge, radius, middle + Offset(0f, unit / 2))
                drawCircle(grade.color, radius, middle)
                val disc = Path().apply { addOval(Rect(middle, radius)) }
                val upper = Path().apply { addOval(Rect(middle - Offset(0f, unit / 2), radius)) }
                clipPath(upper, ClipOp.Difference) { drawPath(disc, innerEdge) }
            }
            .padding(bottom = size / 19),
        contentAlignment = Alignment.Center,
    ) {
        // The glyph belongs to the picture: it follows the disc, not the text size of the system.
        val letter = with(LocalDensity.current) { (size * RcBoardTokens.badgeGlyphSize).toSp() }
        BasicText(
            text = grade.glyph.orEmpty(),
            style = TextStyle(
                color = RcBoardTokens.badgeGlyph,
                fontFamily = RcMono,
                fontWeight = FontWeight.Bold,
                fontSize = letter,
                lineHeight = letter,
                letterSpacing = RcBoardTokens.badgeGlyphTracking.em,
                // The font joins "!?" into one sign that is drawn beside its own box.
                fontFeatureSettings = "liga 0, calt 0",
            ),
            softWrap = false,
        )
    }
}

/** The badge on a king when the game is over. The picture follows the colour of the king. */
@Composable
fun RcEndBadgeView(
    badge: RcEndBadge,
    onWhiteKing: Boolean,
    modifier: Modifier = Modifier,
    size: Dp = RcBoardTokens.badgeTable.dp,
    description: String? = badge.label,
) {
    Image(painterResource(badge.res(onWhiteKing)), description, modifier.size(size))
}
