package tech.playchess.replaychess.feature.learn.support

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer

/** The king that stands in check in this position. */
internal fun checkedKing(fen: String): Square? =
    runCatching { Chess(fen) }.getOrNull()?.let { chess -> if (chess.isCheck) chess.king(chess.turn) else null }

/** A board to look at: the position after a move of a line. */
@Composable
internal fun rememberStudyBoard(fen: String, orientation: Side, lastMove: UciMove?): BoardModel = remember(fen, orientation, lastMove) {
    BoardModel(fen, orientation, lastMove, checkedKing(fen), transition = BoardTransition.Review)
}

/** The sound of a move on the board. */
internal fun soundOf(san: String): SoundCue = when {
    san.endsWith('+') || san.endsWith('#') -> SoundCue.Check
    '=' in san -> SoundCue.Promote
    san.startsWith("O-O") -> SoundCue.Castle
    'x' in san -> SoundCue.Capture
    else -> SoundCue.Move
}

private fun hapticOf(san: String): HapticCue = when {
    san.endsWith('+') || san.endsWith('#') -> HapticCue.Check
    'x' in san -> HapticCue.Capture
    else -> HapticCue.MoveLanded
}

/** What a move on the board sounds and feels like. */
internal class MoveCues(private val sounds: SoundPlayer, private val haptics: Haptics) {
    fun prepare() = sounds.prepare()

    /** Only the sound: something else is felt. */
    fun sound(san: String) = sounds.play(soundOf(san))

    fun moved(san: String) {
        sound(san)
        haptics.perform(hapticOf(san))
    }

    fun wrong() {
        sounds.play(SoundCue.Illegal)
        haptics.perform(HapticCue.AnswerWrong)
    }
}
