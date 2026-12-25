package tech.playchess.replaychess.feature.game.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcControlBar
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.designsystem.component.RcOfferBar
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.isPlayingNow

/** The row of buttons at the bottom of the stage. */
@Composable
internal fun GameControls(stage: GameStage, game: ClientGame, view: GameViewState) {
    val services = stage.services
    val sound = services.prefs.preferences.collectAsState().value.sound
    val controls = Controls(stage, game, view, isSoundOn = sound.volume > 0 && sound.board) { services.haptics.perform(HapticCue.Select) }
    RcControlBar(controls.shown)
}

private class Controls(
    private val stage: GameStage,
    private val game: ClientGame,
    private val view: GameViewState,
    private val isSoundOn: Boolean,
    private val tick: () -> Unit,
) {
    val shown: List<RcControl>
        get() = when (view.actions) {
            GameViewState.Actions.None, GameViewState.Actions.Waiting, GameViewState.Actions.Disabled -> listOf(flip, more)
            GameViewState.Actions.Study -> listOf(RcControl("Moves Locked", RcIcon.MovesLocked, enabled = false) {}, flip, more)
            GameViewState.Actions.Abort -> listOf(abort, flip, more)
            GameViewState.Actions.Online -> listOf(back, next, draw, more)
            GameViewState.Actions.Bot -> when {
                game.view != null -> listOf(back, next, flip, more)
                stage.legend != null && stage.device?.bot?.allowsAssists != true -> listOf(restart, draw, flip, more)
                else -> listOf(hint, undo, draw, more)
            }
            GameViewState.Actions.Spectator -> listOf(back, next, flip, more)
            GameViewState.Actions.Over -> listOf(back, next, flip, RcControl("Result", RcIcon.Selected, onClick = stage::showResult))
        }

    private val back get() = RcControl("Back", RcIcon.MovePrevious, enabled = stage.canStepBack, spoken = "Previous move") { stage.step(-1) }
    private val next get() = RcControl("Next", RcIcon.MoveNext, enabled = stage.canStepForward, spoken = "Next move") { stage.step(1) }
    private val flip get() = RcControl("Flip Board", RcIcon.FlipBoard) { stage.isFlipped = !stage.isFlipped }
    private val abort get() = RcControl("Abort Game", RcIcon.Close) { stage.question = GameStage.Question.Abort }

    private val draw
        get() = RcControl(
            if (view.draw.sent) "Offer Sent" else "Offer Draw",
            RcIcon.OfferDraw,
            isOn = view.draw.sent,
            enabled = !view.draw.disabled,
            onClick = stage.controller::offerDraw,
        )

    private val hint: RcControl
        get() {
            val isMyMove = game.state.phase == GameTurnPhase.Playing && game.state.turn == stage.mySide
            return RcControl("Hint", RcIcon.Hint, isOn = game.bot?.hint != null, enabled = isMyMove) {
                tick()
                stage.device?.bot?.showHint()
            }
        }

    private val undo: RcControl
        get() {
            val canUndo = stage.device?.bot?.canUndo == true && game.bot?.thinking != true
            return RcControl("Undo", RcIcon.TakeBack, enabled = canUndo, spoken = "Take back your last move") {
                tick()
                stage.device?.bot?.undo()
            }
        }

    private val restart: RcControl
        get() {
            val isRestarting = game.bot?.creating == BotGameView.Creating.Restart
            return RcControl("Restart", RcIcon.Rematch, loading = isRestarting, spoken = "Restart from the position") {
                // The first moves are quickly made again.
                if (stage.myMoves >= 2) stage.question = GameStage.Question.Restart else stage.playAgain(BotGameView.Creating.Restart)
            }
        }

    private val more: RcControl
        get() {
            val resign = if (game.isPlayingNow) "Resign, " else ""
            return RcControl(
                "More",
                RcIcon.More,
                spoken = "More: ${resign}Flip Board, Sound ${if (isSoundOn) "on" else "off"}, Board settings",
            ) { stage.sheet = GameStage.Sheet.More }
        }
}

/** The offers of the opponent, and the own rematch offer that waits. */
@Composable
internal fun GameOffers(stage: GameStage, view: GameViewState) {
    val seats = stage.seats
    val controller = stage.controller
    when (view.bar) {
        GameViewState.OfferBar.Draw -> RcOfferBar(
            seats.opponent,
            "offers a draw",
            onDecline = { controller.answerDraw(false) },
            onAccept = { controller.answerDraw(true) },
        )
        GameViewState.OfferBar.RematchIn -> RcOfferBar(
            seats.opponent,
            "wants a rematch · you’d play ${seats.me.opposite.label}",
            onDecline = { controller.answerRematch(false) },
            onAccept = { controller.answerRematch(true) },
            until = view.countdown?.let { stage.until(it.endsAt) },
        )
        GameViewState.OfferBar.RematchOut -> RcOfferBar(
            "Rematch offered",
            "· colours swap, you’ll play ${seats.me.opposite.label}",
            onDecline = controller::cancelRematch,
            onAccept = {},
            decline = "Cancel",
            accept = null,
        )
        null -> Unit
    }
}
