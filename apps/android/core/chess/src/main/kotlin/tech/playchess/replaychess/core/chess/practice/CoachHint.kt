package tech.playchess.replaychess.core.chess.practice

import tech.playchess.replaychess.core.chess.bot.Hints
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Tactics
import tech.playchess.replaychess.core.chess.rules.chessOrNull

/**
 * The coach's words for a hint, the same as the server's template (`POST /api/coach/hint`). They name only facts of the position:
 * "Look at your rook on f1.", then "Rxf5 wins the loose bishop on f5."
 */
object CoachHint {
    private const val MAX_LENGTH = 200
    private val GAINS = mapOf(1 to "a pawn", 3 to "a piece", 5 to "a rook", 9 to "the queen")

    /** Null when the position cannot be read or [bestUci] is not legal in it. [level] is 1 or 2. */
    fun text(fen: String, bestUci: String, level: Int): String? {
        val before = chessOrNull(fen) ?: return null
        val after = before.copy()
        val move = after.play(bestUci) ?: return null
        if (level == 1) return "Look at your ${move.piece.label} on ${move.from}."
        val words = motif(before, move, after)
        return (if (words == null) "${move.san} is the engine’s move here." else "${move.san} $words.").take(MAX_LENGTH)
    }

    /** One served answer is enough for the same question. */
    fun cacheKey(fen: String, bestUci: String, level: Int): String = "${Hints.positionKey(fen)}|$bestUci|$level"

    /** The first thing worth a word about the move. */
    private fun motif(before: Chess, move: Move, after: Chess): String? {
        if (move.isMate) return "is mate"
        val targets = Tactics.forkTargets(after, move.to)
        if (targets.size >= 2 && move.piece != PieceKind.KING) {
            val kinds = targets.mapNotNull { after[it]?.kind }.sortedBy { it != PieceKind.KING }
            return "forks ${joined(kinds.map { "the ${it.label}" })}"
        }
        val captured = move.captured
        val promotion = move.promotion
        if (captured != null && !move.isEnPassant && Tactics.isUndefended(before, move.to)) {
            return "wins the loose ${captured.label} on ${move.to}"
        }
        if (promotion != null && captured == null) return "promotes to a ${promotion.label}"
        val gain = Tactics.exchangeGain(before.fen, move.uci) ?: 0
        return when {
            gain > 0 -> "wins ${GAINS[gain] ?: "material"}"
            move.isCheck -> "gives check"
            else -> Tactics.pins(after).firstOrNull { it.pinner == move.to }?.let { "pins the ${after[it.pinned]?.kind?.label} on ${it.pinned}" }
        }
    }

    private fun joined(names: List<String>): String = "${names.dropLast(1).joinToString(", ")} and ${names.last()}"
}
