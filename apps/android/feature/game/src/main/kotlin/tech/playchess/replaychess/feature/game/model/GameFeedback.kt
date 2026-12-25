package tech.playchess.replaychess.feature.game.model

import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.wire.moveList
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import tech.playchess.replaychess.feature.game.copy.GameSpeech
import tech.playchess.replaychess.feature.game.copy.ResultText
import tech.playchess.replaychess.feature.game.copy.Seats

/**
 * What the person hears, feels and is told when the game goes from one state to the next. Pure, so that every rule of
 * `docs/native/analysis/03` sections 12 and 15 has a test.
 */
internal data class GameFeedback(
    val sounds: List<Sound> = emptyList(),
    val haptic: HapticCue? = null,
    /** For TalkBack. */
    val spoken: List<String> = emptyList(),
    /** The words may interrupt what TalkBack says. */
    val isUrgent: Boolean = false,
) {
    data class Sound(val cue: SoundCue, val byOpponent: Boolean = false)

    companion object {
        private val NONE = GameFeedback()

        /** [ended]: the words of the end when it came with this change. */
        fun between(old: ClientGame, new: ClientGame, seats: Seats, ended: ResultText?): GameFeedback {
            if (old.state.ref != new.state.ref) return NONE
            return Builder(old, new, seats).build(ended)
        }

        /** The first that fits: check, promotion, castling, capture, move. */
        fun cue(move: Move): SoundCue = when {
            '+' in move.san || '#' in move.san -> SoundCue.Check
            move.promotion != null -> SoundCue.Promote
            move.castling != null -> SoundCue.Castle
            move.isCapture -> SoundCue.Capture
            else -> SoundCue.Move
        }
    }

    private class Builder(private val old: ClientGame, private val new: ClientGame, private val seats: Seats) {
        private val me = new.side
        private val sounds = mutableListOf<Sound>()
        private var haptic: HapticCue? = null
        private val spoken = mutableListOf<String>()
        private var isUrgent = false

        fun build(ended: ResultText?): GameFeedback {
            val isEnd = old.state.phase != GameTurnPhase.Ended && new.state.phase == GameTurnPhase.Ended && old.joined
            for ((move, isCheck) in newMoves()) {
                val isMine = move.side == me
                if (new.animate && !isEnd && me != null) {
                    sounds += Sound(cue(move), byOpponent = !isMine)
                    haptic = if (isCheck && !isMine) HapticCue.Check else if (move.isCapture) HapticCue.Capture else HapticCue.MoveLanded
                }
                spoken += GameSpeech.move(move.san, move.side, seats)
                if (isCheck && !isMine && me != null) isUrgent = true
            }
            if (isEnd) return end(ended)
            if (me != null && old.joined) player()
            return GameFeedback(sounds, haptic, spoken, isUrgent)
        }

        private fun end(ended: ResultText?): GameFeedback {
            if (ended != null) spoken += GameSpeech.ended(ended)
            val feel = when (ended?.outcome) {
                null -> null
                RcResultOutcome.Victory -> HapticCue.GameWon
                RcResultOutcome.Defeat -> HapticCue.GameLost
                else -> HapticCue.GameDrawn
            }
            return GameFeedback(listOf(Sound(SoundCue.GameEnd)), feel.takeIf { me != null }, spoken)
        }

        private fun player() {
            val before = old.state
            val after = new.state
            val waited = before.phase == GameTurnPhase.Waiting || before.phase == GameTurnPhase.Study
            val runs = after.phase == GameTurnPhase.FirstMove || after.phase == GameTurnPhase.Playing
            if (waited && runs && after.moves.isEmpty()) sounds.add(0, Sound(SoundCue.GameStart))
            if (new.premove != null && new.premove != old.premove) sounds += Sound(SoundCue.Premove)
            val message = new.toast?.takeIf { it != old.toast }
            if (message?.code == GameToastCode.Illegal) sounds += Sound(SoundCue.Illegal)

            val draw = after.drawOffer
            if (draw != null && before.drawOffer == null && draw.by != me) notify("${seats.opponent} offers a draw.")
            val rematch = after.rematch
            if (rematch != null && before.rematch == null && rematch.by != me) notify("${seats.opponent} wants a rematch.")
            if (before.phase == GameTurnPhase.Playing && after.phase == GameTurnPhase.Playing) {
                val was = before.players[seats.opponentSide].online
                val isHere = after.players[seats.opponentSide].online
                if (was && !isHere && after.frozen == null) notify("${seats.opponent} disconnected.")
                if (!was && isHere) spoken += "${seats.opponent} reconnected."
            }
            if (!old.isConnectionDown && new.isConnectionDown && new.isPlayingNow) spoken += "Connection lost. Reconnecting."
            if (message?.code == GameToastCode.Reconnected) {
                val san = message.params.san
                spoken += if (san == null) "Back online." else "Back online. $san was sent."
            }
        }

        private fun notify(text: String) {
            sounds += Sound(SoundCue.Notify)
            haptic = HapticCue.OfferReceived
            spoken += text
        }

        /** With true for a move that gives check. At most two: more than that is a snapshot after a reconnect. */
        private fun newMoves(): List<Pair<Move, Boolean>> {
            val before = old.state.moveList
            val after = new.state.moveList
            if (!old.joined || after.size - before.size !in 1..2 || after.subList(0, before.size) != before) return emptyList()
            val chess = try {
                Chess(old.state.fen)
            } catch (_: FenException) {
                return emptyList()
            }
            return after.drop(before.size).mapNotNull { uci -> chess.play(uci)?.let { it to chess.isCheck } }
        }
    }
}
