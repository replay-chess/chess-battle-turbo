package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.chessOrNull

/** Where the stored move mates, every other mate is right, too. */
object Mates {
    /** False for a move that is not legal. */
    fun givesMate(fen: String, uci: String): Boolean = PlayedMove.of(fen, uci)?.move?.isMate ?: false

    /** Every move that mates at once. */
    fun matingMoves(fen: String): List<String> =
        chessOrNull(fen)?.legalMoves()?.filter { it.isMate }?.map { it.uci }.orEmpty()

    /** True when both the move of the solution and another move mate. */
    fun isAlternative(fen: String, expected: String, played: String): Boolean =
        !expected.trim().equals(played.trim(), ignoreCase = true) && givesMate(fen, expected) && givesMate(fen, played)
}
