package tech.playchess.replaychess.core.designsystem.theme

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.CutCornerShape
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.LocalRcColors
import tech.playchess.replaychess.core.designsystem.generated.LocalRcTypography
import tech.playchess.replaychess.core.designsystem.generated.RC_CHROME_MAX_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcMotionSetting
import tech.playchess.replaychess.core.designsystem.generated.RcTypography
import tech.playchess.replaychess.core.designsystem.generated.rcColors
import tech.playchess.replaychess.core.designsystem.generated.rcTypography

/** True when nothing should move: pass it to `RcMotionToken.spec`. */
val LocalRcReduceMotion = staticCompositionLocalOf { false }

/** `RcTheme.colors.text`, `RcTheme.type.body`, `RcTheme.reduceMotion`. */
object RcTheme {
    val colors: RcColors
        @Composable @ReadOnlyComposable
        get() = LocalRcColors.current

    val type: RcTypography
        @Composable @ReadOnlyComposable
        get() = LocalRcTypography.current

    val reduceMotion: Boolean
        @Composable @ReadOnlyComposable
        get() = LocalRcReduceMotion.current
}

/**
 * Colours, type, motion and press feedback of the app. Material components inside it get our colours and square shapes, so
 * use them for their behaviour, never for their look.
 *
 * @param motion the preference `appearance.motion`. The system's Remove Animations setting wins over it (ruling R14)
 */
@Composable
fun RcTheme(
    dark: Boolean = isSystemInDarkTheme(),
    motion: RcMotionSetting = RcMotionSetting.System,
    highContrast: Boolean = systemHighContrast(),
    content: @Composable () -> Unit,
) {
    val colors = rcColors(dark, highContrast)
    val density = LocalDensity.current
    val heightPx = LocalWindowInfo.current.containerSize.height
    val heightDp = if (heightPx > 0) heightPx / density.density else 852f
    val typography = remember(heightDp) { rcTypography(heightDp) }
    val systemReduces = systemReducesMotion()
    CompositionLocalProvider(
        LocalRcColors provides colors,
        LocalRcTypography provides typography,
        LocalRcReduceMotion provides (systemReduces || motion.reduces(systemReduces)),
        LocalIndication provides RcPressIndication(colors.pressedOverlay),
        // The app speaks English only, also on a phone that reads from right to left (supportsRtl is off).
        LocalLayoutDirection provides LayoutDirection.Ltr,
    ) {
        MaterialTheme(colorScheme = colors.toMaterial(), shapes = SquareShapes) {
            CompositionLocalProvider(
                LocalContentColor provides colors.text,
                LocalTextStyle provides typography.body,
                LocalIndication provides RcPressIndication(colors.pressedOverlay),
                LocalTextSelectionColors provides TextSelectionColors(colors.accent, colors.accentSelection),
                content = content,
            )
        }
    }
}

/** From this text size on, words that stood beside a ring or beside buttons have a row of their own. */
const val RC_TALL_FONT_SCALE: Float = 1.5f

/** Fixed chrome (bars, clocks, tags) follows the text size of the system up to 1.3 and no further. */
@Composable
fun RcChromeFontScale(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    if (density.fontScale <= RC_CHROME_MAX_FONT_SCALE) {
        content()
    } else {
        CompositionLocalProvider(
            LocalDensity provides Density(density.density, RC_CHROME_MAX_FONT_SCALE),
            content = content,
        )
    }
}

private val Square = CutCornerShape(0.dp)
private val SquareShapes = Shapes(extraSmall = Square, small = Square, medium = Square, large = Square, extraLarge = Square)

private fun RcColors.toMaterial(): ColorScheme {
    val base = if (isDark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = accent,
        onPrimaryContainer = onAccent,
        inversePrimary = onAccent,
        secondary = accent,
        onSecondary = onAccent,
        secondaryContainer = fill,
        onSecondaryContainer = text,
        tertiary = accent,
        onTertiary = onAccent,
        tertiaryContainer = fill,
        onTertiaryContainer = text,
        background = bg,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceElevated,
        onSurfaceVariant = textSoft,
        surfaceTint = surface,
        inverseSurface = text,
        inverseOnSurface = bg,
        error = bad,
        onError = onDanger,
        errorContainer = badBackground,
        onErrorContainer = bad,
        outline = borderStrong,
        outlineVariant = border,
        scrim = scrim,
        surfaceBright = surface,
        surfaceDim = bg,
        surfaceContainerLowest = surface,
        surfaceContainerLow = surface,
        surfaceContainer = surface,
        surfaceContainerHigh = surface,
        surfaceContainerHighest = surfaceElevated,
    )
}
