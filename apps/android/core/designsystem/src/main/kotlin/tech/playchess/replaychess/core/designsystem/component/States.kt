package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcPiece
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Something to press: the main action of an empty state, a result or a review. */
class RcAction(
    val label: String,
    val icon: RcIcon? = null,
    val enabled: Boolean = true,
    val loading: Boolean = false,
    val onClick: () -> Unit,
)

/**
 * A screen or a list without anything in it: what is missing, why, and one thing to do.
 *
 * @param art the 3D picture. While it is not in the app, the dashed rows and [icon] stand in its place, and the two error
 *   pictures are drawn
 * @param link a second, quieter way
 */
@Composable
fun RcEmptyState(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    art: RcArt? = null,
    icon: RcIcon? = null,
    action: RcAction? = null,
    link: RcAction? = null,
) {
    val colors = RcTheme.colors
    val picture = art?.takeIf(RcArt::isAvailable)
    Column(
        modifier.fillMaxWidth().padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s32),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        when {
            picture != null -> RcArtImage(picture)
            art == RcArt.Error404 || art == RcArt.Error500 -> RcFallenKing()
            else -> {
                GhostRows()
                if (icon != null) RcIconDisc(icon)
            }
        }
        RcText(title, RcTextRole.EmptyPage, Modifier.semantics { heading() }, color = colors.text, textAlign = TextAlign.Center)
        RcText(
            body,
            RcTextRole.Body,
            Modifier.widthIn(max = RcSize.readableMaxWidth),
            color = colors.textSoft,
            textAlign = TextAlign.Center,
        )
        Actions(action, link)
    }
}

/** The same inside a card: smaller, without the dashed rows. */
@Composable
fun RcEmptyCard(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    icon: RcIcon? = null,
    action: RcAction? = null,
    link: RcAction? = null,
) {
    val colors = RcTheme.colors
    Column(
        modifier.fillMaxWidth().background(colors.surface).border(RcStroke.hairline, colors.border).padding(CardPadding),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        if (icon != null) RcIconDisc(icon)
        RcText(title, RcTextRole.CardSerif, Modifier.semantics { heading() }, color = colors.text, textAlign = TextAlign.Center)
        RcText(body, RcTextRole.ButtonSecondary, color = colors.textSoft, textAlign = TextAlign.Center)
        Actions(action, link)
    }
}

/** Something went wrong with a whole screen. TalkBack says it when it appears. */
@Composable
fun RcErrorState(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    art: RcArt = RcArt.Error500,
    icon: RcIcon = RcIcon.StatusWarn,
    action: RcAction? = null,
    link: RcAction? = null,
) {
    RcEmptyState(title, body, modifier.semantics { liveRegion = LiveRegionMode.Polite }, art, icon, action, link)
}

/** A 3D picture at the size of its slot, never larger than it was made. Nothing while the picture is not in the app. */
@Composable
fun RcArtImage(art: RcArt, modifier: Modifier = Modifier, size: Dp = art.size) {
    if (!art.isAvailable) return
    Image(painterResource(art.res(RcTheme.colors.isDark)), null, modifier.size(minOf(size, art.size)))
}

@Composable
private fun Actions(action: RcAction?, link: RcAction?) {
    if (action != null) {
        RcButton(action.label, action.onClick, Modifier.padding(top = RcSpacing.s8), icon = action.icon, enabled = action.enabled, loading = action.loading)
    }
    if (link != null) RcButton(link.label, link.onClick, variant = RcButtonVariant.Text, icon = link.icon, loading = link.loading)
}

/** An icon in a circle: in an empty card, and at the top of a sheet that asks something. */
@Composable
fun RcIconDisc(icon: RcIcon, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Box(
        modifier
            .padding(top = RcSpacing.s4)
            .size(40.dp)
            .background(colors.surface, CircleShape)
            .border(RcStroke.hairline, colors.borderStrong, CircleShape),
        contentAlignment = Alignment.Center,
    ) { RcIconImage(icon, size = 18.dp, weight = RcIconWeight.Light, tint = colors.textSoft) }
}

/**
 * The picture of the error pages: four by four squares, the white king stands and the black king lies on its side
 * (`apps/web/components/system/FallenKing.tsx`).
 */
@Composable
fun RcFallenKing(modifier: Modifier = Modifier, size: Dp = 104.dp) {
    val king = Modifier.size(size * KING)
    Box(
        modifier
            .size(size)
            .rcShadow(RcShadows.toast)
            .drawBehind {
                val side = this.size.width / 4
                for (row in 0..3) for (column in 0..3) {
                    drawRect(if ((row + column) % 2 == 0) KingLight else KingDark, Offset(column * side, row * side), Size(side, side))
                }
            },
    ) {
        Image(painterResource(RcPiece.WK.res), null, Modifier.offset(size * STANDS, size * STANDS).then(king))
        Image(painterResource(RcPiece.BK.res), null, Modifier.offset(size * LIES, size * LIES).then(king).rotate(FALL))
    }
}

private val KingLight = Color(0xFFE2E2E2)
private val KingDark = Color(0xFF8A8A8A)
private const val KING = 0.4375f
private const val STANDS = 0.03125f
private const val LIES = 0.53125f
private const val FALL = -78f

/** Where the rows will be. */
@Composable
private fun GhostRows() {
    val color = RcTheme.colors.borderDashed
    Column(
        Modifier.widthIn(max = RcSize.readableMaxWidth).fillMaxWidth().clearAndSetSemantics { },
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        listOf(RcOpacity.ghostRow1, RcOpacity.ghostRow2, RcOpacity.ghostRow3).forEach { strength ->
            Spacer(
                Modifier.fillMaxWidth().height(44.dp).alpha(strength).drawBehind {
                    val line = RcStroke.hairline.toPx()
                    val dash = 4.dp.toPx()
                    drawRect(
                        color,
                        Offset(line / 2, line / 2),
                        Size(size.width - line, size.height - line),
                        style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash))),
                    )
                },
            )
        }
    }
}

private val CardPadding = 18.dp
