package tech.playchess.replaychess.feature.game.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.add
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.board.game.RcMoveList
import tech.playchess.replaychess.core.data.model.GamePosition
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.LegendGame
import tech.playchess.replaychess.core.data.model.SoundPreferences
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcDialogWindow
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetHeight
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.LegendCopy
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.isPlayingNow

/** Which sheet is on the screen: the one that was asked for, or the last one while it still slides away. */
@Stable
private class SheetState(private val stage: GameStage) {
    var shown: GameStage.Sheet? by mutableStateOf(null)
    private var next: (() -> Unit)? = null

    /** Closes the sheet, then does it: a screen or another sheet must not come up behind this one. */
    val leave: (() -> Unit) -> Unit = {
        next = it
        stage.sheet = null
    }

    fun gone() {
        shown = null
        next?.invoke()
        next = null
        shown = stage.sheet
    }

    fun dismissed() {
        if (stage.sheet == shown) stage.sheet = null
        next = null
        shown = stage.sheet
    }
}

/** Everything that opens over the game: one thing at a time, and never over the running clock without saying so. */
@Composable
internal fun GameSheets(stage: GameStage, view: GameViewState) {
    Questions(stage)
    val state = remember(stage) { SheetState(stage) }
    val wanted = stage.sheet
    LaunchedEffect(wanted) { if (state.shown == null) state.shown = wanted }
    val sheet = state.shown ?: return
    key(sheet) {
        when (sheet) {
            GameStage.Sheet.Moves -> Sheet(state, wanted, "Moves", RcSheetHeight.Sixty, bare = true) {
                val game = stage.controller.game
                RcMoveList(
                    stage.moves,
                    game.view ?: game.state.absolutePly,
                    {
                        stage.show(it)
                        stage.sheet = null
                    },
                    earlier = stage.earlierMoves,
                    mutesEarlier = stage.legend != null,
                    contentPadding = WindowInsets.navigationBars.add(WindowInsets(RcSpacing.s16, RcSpacing.s8, RcSpacing.s16, RcSpacing.s8)).asPaddingValues(),
                )
            }
            GameStage.Sheet.More -> Sheet(state, wanted, "More") { MoreMenu(stage, view, state.leave) }
            GameStage.Sheet.Board -> Sheet(state, wanted, "Board settings", RcSheetHeight.Ninety) { BoardSheet(stage.services.prefs, stage.isMyClockRunning) }
            GameStage.Sheet.Share -> Sheet(state, wanted, "Share or Download This Game") { ShareSheet(stage) }
            GameStage.Sheet.Watch -> Sheet(state, wanted, "Watch Another Game", RcSheetHeight.Sixty) { LiveGamesSheet(stage, state.leave) }
            GameStage.Sheet.Result -> Sheet(state, wanted, null, bare = true) {
                GameOverCard(stage, view, fills = false, leave = state.leave)
            }
        }
    }
}

/** [bare]: the content scrolls by itself and has the whole width. */
@Composable
private fun Sheet(
    state: SheetState,
    wanted: GameStage.Sheet?,
    title: String?,
    height: RcSheetHeight = RcSheetHeight.Auto,
    bare: Boolean = false,
    content: @Composable () -> Unit,
) = RcSheet(
    onDismiss = state::dismissed,
    title = title,
    height = height,
    scrolls = !bare,
    padded = !bare,
    open = wanted == state.shown,
    onGone = state::gone,
) { content() }

private val GameStage.isMyClockRunning: Boolean
    get() = state.phase == GameTurnPhase.Playing && state.tc != null && state.clocks.run == mySide

@Composable
private fun Questions(stage: GameStage) {
    val navigator = LocalNavigator.current
    val question = stage.question ?: return
    val dialog = when (question) {
        GameStage.Question.Resign -> ask(
            "Resign this game?",
            GameCopy.resignMessage(stage.seats, stage.state, isReviewed = stage.isOnServer),
            "Resign",
            stage.controller::resign,
        )
        GameStage.Question.Abort -> ask("Abort this game?", "Nobody wins, and it is not rated.", "Abort Game", stage.controller::abort)
        GameStage.Question.Leave -> ask("Leave this game?", GameCopy.leaveMessage(stage.state), "Leave", navigator::pop)
        GameStage.Question.Restart ->
            ask(LegendCopy.RESTART_TITLE, LegendCopy.RESTART_MESSAGE, "Restart") { stage.playAgain(BotGameView.Creating.Restart) }
    }
    RcDialogWindow(dialog) { stage.question = null }
}

private fun ask(title: String, text: String, confirm: String, onConfirm: () -> Unit) =
    RcDialog(title, text, confirm, onConfirm, dismissLabel = "Keep Playing", destructive = true)

/** "More": what a game needs now and then. */
@Composable
private fun MoreMenu(stage: GameStage, view: GameViewState, leave: (() -> Unit) -> Unit) {
    val services = stage.services
    val navigator = LocalNavigator.current
    val isPlaying = stage.controller.game.isPlayingNow
    val state = stage.state
    val legend = stage.legend
    val sound = services.prefs.preferences.collectAsState().value.sound
    val isSoundOn = sound.volume > 0 && sound.board

    @Composable
    fun row(title: String, icon: RcIcon, value: String? = null, note: String? = null, isLast: Boolean = false, onClick: () -> Unit) =
        RcSettingsRow(title, onClick, icon = icon, value = value, note = note, chevron = false, last = isLast)

    Column {
        val position = state.position
        if (legend != null) Head(stage, legend) else if (position != null) Head(position)
        Column(Modifier.bleed(RcSpacing.sheetPadding)) {
            if (state.moves.isNotEmpty()) row("Moves", RcIcon.MoveList) { stage.sheet = GameStage.Sheet.Moves }
            row("Flip Board", RcIcon.FlipBoard) {
                stage.isFlipped = !stage.isFlipped
                stage.sheet = null
            }
            val bot = stage.device?.bot
            if (legend != null && isPlaying && bot != null) {
                val isOn = bot.allowsAssists
                row("Hints and Undo", RcIcon.Hint, if (isOn) "On" else "Off", LegendCopy.ASSISTS_NOTE.takeIf { !isOn }) { bot.setAssists(!isOn) }
                if (isOn) row("Restart", RcIcon.Rematch) { leave { stage.question = GameStage.Question.Restart } }
            }
            row("Sound", if (isSoundOn) RcIcon.SoundOn else RcIcon.SoundOff, if (isSoundOn) "On" else "Off") {
                services.prefs.update { all ->
                    val volume = if (!isSoundOn && all.sound.volume == 0) SoundPreferences().volume else all.sound.volume
                    all.copy(sound = all.sound.copy(board = !isSoundOn, volume = volume))
                }
                if (!isSoundOn) services.sounds.play(SoundCue.Move, byOpponent = false)
            }
            row("Board settings", RcIcon.SettingsBoard) { stage.sheet = GameStage.Sheet.Board }
            if (!isPlaying && !stage.isBot) {
                val own = services.session.state.collectAsState().value.me?.user?.ref
                for (player in listOf(state.players.w, state.players.b)) {
                    val ref = player.ref ?: continue
                    if (player.isBot || ref == own) continue
                    row("Profile of ${player.displayName}", RcIcon.TabProfile) { leave { navigator.push(AppRoute.PlayerByRef(ref)) } }
                }
            }
            if (stage.mySide == null || state.phase == GameTurnPhase.Ended) {
                row("Share or Download This Game", RcIcon.Share) { stage.sheet = GameStage.Sheet.Share }
            }
            val opponent = state.players[stage.seats.opponentSide].ref
            if (stage.mySide != null && !stage.isBot && opponent != null) {
                val target = ReportTarget.Game(stage.ref, opponent, stage.seats.opponent)
                row("Report This Game", RcIcon.Report, isLast = !isPlaying) { leave { navigator.present(AppRoute.Report(target)) } }
            }
            if (isPlaying && (view.actions == GameViewState.Actions.Abort || bot?.canAbort == true)) {
                RcSettingsRow(
                    "Abort Game",
                    { leave { stage.question = GameStage.Question.Abort } },
                    icon = RcIcon.Close,
                    chevron = false,
                    destructive = true,
                    last = true,
                )
            } else if (isPlaying && state.phase == GameTurnPhase.Playing) {
                RcSettingsRow(
                    "Resign…",
                    { leave { stage.question = GameStage.Question.Resign } },
                    icon = RcIcon.Resign,
                    chevron = false,
                    destructive = true,
                    last = true,
                )
            }
        }
    }
}

@Composable
private fun Head(stage: GameStage, legend: LegendGame) = Head(
    stage.state.position?.name ?: LegendCopy.versus(legend),
    "${LegendCopy.subtitle(legend, stage.state.tc?.label)}. ${LegendCopy.SAVED}",
)

@Composable
private fun Head(position: GamePosition) =
    Head(position.name, listOf(position.event, position.year?.toString(), position.afterLabel).filter { !it.isNullOrEmpty() }.joinToString(" · "))

@Composable
private fun Head(title: String, note: String) {
    val colors = RcTheme.colors
    Column(Modifier.fillMaxWidth().padding(bottom = RcSpacing.s12).semantics(mergeDescendants = true) { heading() }) {
        RcText(title, RcTextRole.CardSerif, color = colors.text)
        if (note.isNotEmpty()) RcText(note, RcTextRole.Ui, color = colors.textSoft)
    }
}
