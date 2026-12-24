package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcAvatar
import tech.playchess.replaychess.core.designsystem.generated.RcMono
import tech.playchess.replaychess.core.designsystem.generated.RcSerif
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

enum class RcAvatarStyle {
    /** Initials on one of six gradients, always the same one for the same [seed][RcAvatarView]. */
    Gradient,

    /** Grey with a line: the signed-in person in a bar, and engines. */
    Neutral,

    /** Accent: "you", and legends without a portrait. */
    Ink,
}

/**
 * A round picture of a person. It is decoration: the name must stand next to it. The initials do not grow with the text size.
 *
 * @param size 28, 32, 36, 56 or 72
 * @param seed the player's reference, or the name without one: the colour is then the same as on the web
 * @param picture the loaded photo. Null while there is none
 */
@Composable
fun RcAvatarView(
    name: String,
    modifier: Modifier = Modifier,
    size: Dp = RcSize.avatarS,
    seed: String = name,
    style: RcAvatarStyle = RcAvatarStyle.Gradient,
    picture: Painter? = null,
) {
    val colors = RcTheme.colors
    val edge = GradientEdge
    val face = when (style) {
        RcAvatarStyle.Gradient -> Modifier.background(RcAvatar.gradient(seed)).border(RcStroke.hairline, edge, CircleShape)
        RcAvatarStyle.Neutral -> Modifier.background(colors.fill).border(RcStroke.hairline, colors.borderStrong, CircleShape)
        RcAvatarStyle.Ink -> Modifier.background(colors.accent)
    }
    Box(modifier.clearAndSetSemantics { }.size(size).clip(CircleShape).then(face), contentAlignment = Alignment.Center) {
        if (picture != null) {
            Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        } else {
            BasicText(rcInitials(name), style = initialsStyle(style, size), maxLines = 1, softWrap = false)
        }
    }
}

@Composable
private fun initialsStyle(style: RcAvatarStyle, size: Dp): TextStyle {
    val colors = RcTheme.colors
    return with(LocalDensity.current) {
        if (style == RcAvatarStyle.Gradient) {
            RcTheme.type.cardSerif.copy(
                color = Color.White,
                fontFamily = RcSerif,
                fontSize = RcAvatar.initialsSize(size.value.toInt()).dp.toSp(),
                shadow = Shadow(InitialsShadow, Offset(0f, 1.dp.toPx()), 1.dp.toPx()),
            )
        } else {
            RcTheme.type.tag.copy(
                color = if (style == RcAvatarStyle.Ink) colors.onAccent else colors.textSoft,
                fontFamily = RcMono,
                fontWeight = FontWeight.Medium,
                fontSize = monoSize(size).toSp(),
            )
        }
    }
}

private fun monoSize(size: Dp): Dp = when {
    size <= RcSize.avatarXS -> 10.dp
    size <= RcSize.avatarM -> 11.dp
    size <= RcSize.avatarL -> 14.dp
    else -> 16.dp
}

private val GradientEdge = Color.Black.copy(alpha = 0.08f)
private val InitialsShadow = Color.Black.copy(alpha = 0.18f)

/** The first letter or digit of the first two words, in capitals. "?" without any. */
fun rcInitials(name: String): String =
    name.trim().split(Regex("\\s+"))
        .mapNotNull { word -> word.codePoints().toArray().firstOrNull(Character::isLetterOrDigit) }
        .take(2)
        .joinToString("") { String(Character.toChars(it)) }
        .uppercase(java.util.Locale.ROOT)
        .ifEmpty { "?" }
