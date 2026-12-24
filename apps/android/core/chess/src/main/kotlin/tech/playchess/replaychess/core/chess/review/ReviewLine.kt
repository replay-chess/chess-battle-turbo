package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square

/**
 * The moves of a finished game with all its positions. Plies count from 0 at the start of this game; position k is the one after k
 * plies. A move that cannot be played ends the line there.
 *
 * @param startPly the ply of the first move in the whole game, for the numbers of the moves
 * @throws tech.playchess.replaychess.core.chess.rules.FenException when [startFen] is not a position
 */
class ReviewLine(startFen: String, val startPly: Int, ucis: List<String>) {
    private val start = Chess(startFen)

    val moves: List<PlayedMove> = PlayedMove.line(startFen, ucis)
    val size: Int get() = moves.size

    /** [position] outside the line gives its nearest end. */
    fun fenAt(position: Int): String = moveBefore(position)?.fen ?: start.fen

    /** The king in check. */
    fun checkAt(position: Int): Square? {
        val move = moveBefore(position)
        return if (move != null) move.checkSquare else if (start.isCheck) start.king(start.turn) else null
    }

    /** The move that led to [position]. */
    fun moveBefore(position: Int): PlayedMove? = moves.getOrNull(minOf(position, size) - 1)

    /** Who moves at [ply]. */
    fun sideAt(ply: Int): Side = if (ply % 2 == 0) start.turn else start.turn.opposite

    /** The number in front of the move. */
    fun numberAt(ply: Int): Int = (startPly + ply) / 2 + 1

    /** "19.Qd2" or "19…Bg3". */
    fun textAt(ply: Int): String = MoveText.numbered(startPly + ply + 1, moves.getOrNull(ply)?.san.orEmpty())

    /** Over the board; [ply] is the last move played, −1 none. */
    fun positionLabel(ply: Int): String = if (ply < 0) "Start position" else "After ${textAt(ply)}"

    /** The nearest ply of the line, from −1. */
    fun nearestPly(ply: Int): Int = ply.coerceIn(-1, size - 1)
}
