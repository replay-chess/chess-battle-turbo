package tech.playchess.replaychess.feature.settings.look

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.lifecycle.compose.LifecycleStartEffect
import tech.playchess.replaychess.core.data.model.SoundPreferences
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSlider
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTick
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.PreferencesPage
import tech.playchess.replaychess.feature.settings.ui.SettingsChoice
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch
import tech.playchess.replaychess.feature.settings.ui.isLargeText
import kotlin.math.roundToInt

/** `11` section 5.4. */
@Composable
internal fun SoundSettings() {
    val sounds = LocalAppServices.current.sounds
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val test = remember { SoundTest(context, sounds, scope) }
    LaunchedEffect(sounds) { sounds.prepare() }
    LifecycleStartEffect(test) { onStopOrDispose { test.stop() } }
    DisposableEffect(test) { onDispose { test.close() } }
    SoundPage(test.playing, test.noVoice, test::play)
}

@Composable
internal fun SoundPage(playing: TestSound?, noVoice: Boolean, play: (TestSound, SoundPreferences) -> Unit) =
    PreferencesPage("Sounds and Voice") { prefs, change ->
        val sound = prefs.sound
        SettingsGroup("Volume") {
            Column(Modifier.padding(vertical = RcSpacing.s8)) {
                Row(
                    Modifier.fillMaxWidth().clearAndSetSemantics {},
                    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically,
                ) {
                    RcText("Master volume", RcTextRole.Body, Modifier.weight(1f), color = RcTheme.colors.text)
                    RcText("${sound.volume}%", RcTextRole.MoveReview, color = RcTheme.colors.text)
                }
                RcSlider(
                    sound.volume.toFloat(), { new -> change { it.copy(sound = it.sound.copy(volume = new.roundToInt())) } }, 0f..100f,
                    "Master volume", step = 5f, ticks = listOf(RcTick(0f, "Off"), RcTick(50f, "50"), RcTick(100f, "100")),
                    valueText = { if (it <= 0f) "Off" else "${it.roundToInt()} percent" },
                )
            }
            SettingsSwitch(
                "Board sounds", sound.board, { on -> change { it.copy(sound = it.sound.copy(board = on)) } },
                note = "Moves, captures, check, game end",
            )
            SettingsSwitch(
                "Low-time tick", sound.lowTimeTick, { on -> change { it.copy(sound = it.sound.copy(lowTimeTick = on)) } },
                note = "Once a second from 0:10", last = true,
            )
        }
        SettingsGroup("Touch") {
            SettingsSwitch(
                "Vibration", sound.haptics, { on -> change { it.copy(sound = it.sound.copy(haptics = on)) } },
                note = "A short tap for moves, checks and mistakes", last = true,
            )
        }
        SettingsGroup("Coach voice") {
            SettingsSwitch(
                "Read coach lines aloud", sound.coachVoice, { on -> change { it.copy(sound = it.sound.copy(coachVoice = on)) } },
                note = "Text appears first; the voice starts after the line is verified",
            )
            SettingsChoice(
                "Voice speed", listOf("0.9" to "0.9×", "1" to "1×", "1.2" to "1.2×"), sound.voiceRate,
                { rate -> change { it.copy(sound = it.sound.copy(voiceRate = rate)) } },
            )
            SettingsRow("Never during timed games", note = "The coach stays silent while clocks run", last = true) { RcTag("Always on") }
        }
        SettingsGroup(
            "Test",
            note = when {
                sound.volume <= 0 -> "Master volume is off, so tests are silent."
                noVoice -> "This phone has no English voice. Install one in its text-to-speech settings."
                playing == null -> "Tap a sound to hear it at your volume."
                else -> "Playing at ${sound.volume}%."
            },
        ) {
            Column(Modifier.padding(top = RcSpacing.s4), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                TestSound.entries.chunked(if (isLargeText) 1 else 2).forEach { line ->
                    Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                        line.forEach { test ->
                            RcButton(
                                test.title, { play(test, sound) },
                                Modifier.weight(1f).fillMaxHeight().testTag("test-${test.name}"), RcButtonVariant.Secondary,
                                icon = if (playing == test) RcIcon.Listen else RcIcon.PlayMoves, enabled = test.canPlay(sound),
                                description = "Play ${test.title}",
                            )
                        }
                    }
                }
            }
        }
    }
