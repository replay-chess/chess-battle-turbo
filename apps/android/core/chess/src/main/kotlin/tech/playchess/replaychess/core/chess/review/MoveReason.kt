package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Tactics

/** The short sentence next to a graded move: "19.Qd2 · Miss. Missed Rxf5, which wins a bishop." */
object MoveReason {
    const val UNGRADED = "Still analysing this move."
    private const val WIN_FROM = 70
    private const val DRAW_FROM = 40

    /** What a missed move was worth. */
    sealed interface Miss {
        data class Mate(val moves: Int) : Miss
        data class Wins(val piece: PieceKind) : Miss
    }

    /** [eval]: the position before the move. [bestUci]: the engine's move there, null when unknown. */
    fun of(grade: MoveGrade, fenBefore: String, bestUci: String?, eval: StoredEval, mover: Side): String {
        val best = bestUci?.let { PlayedMove.of(fenBefore, it) }
        val miss = if (grade == MoveGrade.MISS) missed(fenBefore, best, eval.from(mover)) else null
        return text(grade, best?.san, eval.from(mover).winPercent, miss)
    }

    private fun missed(fenBefore: String, best: PlayedMove?, eval: StoredEval): Miss? {
        val mate = eval.mateIn
        if (mate != null && mate > 0 && eval.code > 0) return Miss.Mate(mate)
        val captured = best?.move?.captured ?: return null
        return if ((Tactics.exchangeGain(fenBefore, best.uci) ?: 0) > 0) Miss.Wins(captured) else null
    }

    /** [winPercent]: the chances before the move of the side that made it. */
    fun text(grade: MoveGrade, best: String?, winPercent: Double, miss: Miss? = null): String = when (grade) {
        MoveGrade.BOOK -> "Known opening theory."
        MoveGrade.FORCED -> "The only legal move."
        MoveGrade.BEST -> "The engine’s top choice."
        MoveGrade.EXCELLENT -> "Almost as good as the engine’s move${if (best == null) "" else ", $best"}."
        MoveGrade.GOOD -> if (best == null) "Fine; the engine had a slightly better move." else "Fine; $best was a little better."
        MoveGrade.GREAT -> {
            val kept = if (winPercent >= WIN_FROM) "win" else if (winPercent >= DRAW_FROM) "draw" else "hold"
            "The only move that keeps the $kept."
        }

        MoveGrade.BRILLIANT -> "A sound sacrifice."
        MoveGrade.INTERESTING -> "An interesting try."
        MoveGrade.INACCURACY, MoveGrade.MISTAKE, MoveGrade.BLUNDER ->
            if (best == null) "The engine had a better move." else "Engine preferred $best."

        MoveGrade.MISS -> when {
            best == null -> "Missed a chance here."
            miss is Miss.Mate -> "Missed $best, a mate in ${miss.moves}."
            miss is Miss.Wins -> "Missed $best, which wins a ${miss.piece.label}."
            else -> "Missed $best."
        }
    }
}
