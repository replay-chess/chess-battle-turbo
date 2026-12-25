package tech.playchess.replaychess.feature.game.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import tech.playchess.replaychess.core.data.model.BoardCoords
import tech.playchess.replaychess.core.data.model.BoardInput
import tech.playchess.replaychess.core.data.model.BoardPreferences
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.PremoveMode
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSquaresSwatch
import tech.playchess.replaychess.core.designsystem.component.RcSwatchCard
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTheme
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The board's settings that make sense in the middle of a game (PL14). Each change is on the board at once. */
@Composable
internal fun BoardSheet(prefs: PreferencesStore, isClockRunning: Boolean) {
    val board = prefs.preferences.collectAsState().value.board
    val change = { change: (BoardPreferences) -> BoardPreferences -> prefs.update { it.copy(board = change(it.board)) } }
    val coords = rememberOn(board.coords, BoardCoords.Off, BoardPreferences().coords)
    val premove = rememberOn(board.premove, PremoveMode.Off, BoardPreferences().premove)
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s24)) {
        if (isClockRunning) RcNote("Your clock is running.", tone = RcBannerTone.Warn)
        Section("Theme") {
            val columns = if (LocalDensity.current.fontScale >= LARGE_TEXT) 1 else 2
            BoardTheme.entries.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                    row.forEach { theme ->
                        val look = RcBoardTheme.fromKey(theme.key)
                        val choose = { change { it.copy(theme = theme) } }
                        RcSwatchCard(look.label, board.theme == theme, choose, Modifier.weight(1f).fillMaxHeight()) {
                            RcSquaresSwatch(look.lightSquare.centre, look.darkSquare.centre)
                        }
                    }
                }
            }
        }
        Section("Display") {
            Column {
                val showCoordinates = { isOn: Boolean -> change { it.copy(coords = if (isOn) coords else BoardCoords.Off) } }
                RcSwitchRow("Coordinates", board.coords != BoardCoords.Off, showCoordinates, sidePadding = false)
                RcSwitchRow("Highlight last move", board.lastMove, { isOn -> change { it.copy(lastMove = isOn) } }, sidePadding = false)
                val showMoves = { isOn: Boolean -> change { it.copy(legalMoves = isOn) } }
                RcSwitchRow("Show legal moves", board.legalMoves, showMoves, last = true, sidePadding = false)
            }
        }
        Section("Moving pieces") {
            RcSegmented(
                listOf(RcOption(BoardInput.Both, "Drag or Tap"), RcOption(BoardInput.Drag, "Drag"), RcOption(BoardInput.Tap, "Tap")),
                board.input,
                { input -> change { it.copy(input = input) } },
                "Moving pieces",
            )
            RcSwitchRow(
                "Premoves",
                board.premove != PremoveMode.Off,
                { isOn -> change { it.copy(premove = if (isOn) premove else PremoveMode.Off) } },
                note = "Timed games against people only",
                last = true,
                sidePadding = false,
            )
        }
        RcText("More settings are in Settings after your game.", RcTextRole.Caption, color = RcTheme.colors.textSoft)
    }
}

/**
 * What a switch turns on when the setting has more than one value for "on": the last one, so that off and on again changes
 * nothing. Settings has the whole choice.
 */
@Composable
private fun <T> rememberOn(value: T, off: T, default: T): T {
    val last = remember { mutableStateOf(if (value == off) default else value) }
    SideEffect { if (value != off) last.value = value }
    return last.value
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline(title)
        content()
    }
}

/** From here on two names do not fit side by side. */
private const val LARGE_TEXT = 1.5f
