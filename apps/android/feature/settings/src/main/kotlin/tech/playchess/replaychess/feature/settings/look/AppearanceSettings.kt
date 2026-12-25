package tech.playchess.replaychess.feature.settings.look

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.MotionChoice
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.designsystem.component.RcRadioCard
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.generated.RcDarkColors
import tech.playchess.replaychess.core.designsystem.generated.RcLightColors
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.list.title
import tech.playchess.replaychess.feature.settings.ui.PreferencesPage
import tech.playchess.replaychess.feature.settings.ui.SettingsChoice
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch

/** `11` section 5.5. */
@Composable
internal fun AppearanceSettings() = PreferencesPage("Appearance") { prefs, change ->
    val look = prefs.appearance
    val systemIsDark = isSystemInDarkTheme()
    SettingsGroup("Theme") {
        Column(Modifier.padding(top = RcSpacing.s4).selectableGroup(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            ThemeChoice.entries.forEach { theme ->
                RcRadioCard(
                    theme.title, theme == look.theme, { change { it.copy(appearance = it.appearance.copy(theme = theme)) } },
                    Modifier.testTag("appearance-${theme.key}"),
                    note = when (theme) {
                        ThemeChoice.Light -> "Warm paper background, dark-brown accent."
                        ThemeChoice.Dark -> "Pure black background, white accent."
                        ThemeChoice.System ->
                            if (look.theme != ThemeChoice.System) "Follows your phone."
                            else "Follows your phone. Right now that is ${if (systemIsDark) "dark" else "light"}."
                    },
                    trailing = { ThemeSwatch(theme) },
                )
            }
        }
    }
    SettingsGroup("Comfort") {
        SettingsSwitch(
            "Dim the board in dark mode", look.dimBoardInDark,
            { on -> change { it.copy(appearance = it.appearance.copy(dimBoardInDark = on)) } },
            note = "Squares at about 85% so the board does not glare",
        )
        SettingsChoice(
            "Motion", listOf(MotionChoice.System to "Match system", MotionChoice.Reduce to "Reduce", MotionChoice.Full to "Full"),
            look.motion, { value -> change { it.copy(appearance = it.appearance.copy(motion = value)) } },
            note = "Reduce turns off slides, pulses and shakes. If your phone removes animations, the app always does too.",
        )
        SettingsRow("Text size", note = "Follows the font size of your phone", last = true) { RcTag("Phone") }
    }
}

/** The ground of a theme with a corner in its accent. */
@Composable
private fun ThemeSwatch(theme: ThemeChoice) {
    val base = if (theme == ThemeChoice.Light) RcLightColors else RcDarkColors
    Spacer(
        Modifier.size(40.dp).background(base.bg).border(RcStroke.hairline, RcTheme.colors.borderStrong).drawBehind {
            if (theme == ThemeChoice.System) {
                val half = Path().apply {
                    lineTo(size.width, 0f)
                    lineTo(0f, size.height)
                    close()
                }
                drawPath(half, RcLightColors.bg)
            }
            val side = RcSpacing.s12.toPx()
            val gap = RcSpacing.s4.toPx()
            drawRect(base.accent, Offset(size.width - side - gap, size.height - side - gap), Size(side, side))
        },
    )
}
