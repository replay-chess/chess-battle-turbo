package tech.playchess.replaychess.feature.coach

import tech.playchess.replaychess.core.chess.game.MoveProse
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.data.model.CoachAnnotation

/** Which of an answer's drawings belong on the board that is shown (`apps/web/lib/coach/drawable.ts`). */
internal object CoachDrawing {
    /**
     * Null when nothing is left to draw: an arrow has to be a legal move here, and a sentence has to name it as one that is
     * played from this position.
     */
    fun of(answer: CoachAnswer, fen: String): CoachAnnotation? {
        val annotation = answer.annotation ?: return null
        val chess = runCatching { Chess(fen) }.getOrNull() ?: return null
        val moves = chess.legalMoves()
        val drawn = annotation.copy(
            arrows = annotation.arrows.filter { arrow ->
                val san = moves.firstOrNull { it.from.name == arrow.from && it.to.name == arrow.to }?.san?.let(MoveProse::bare)
                san != null && answer.sentences.any { sentence ->
                    sentence.checks.any { MoveProse.bare(it.san) == san } && isPlayed(san, sentence.text, chess)
                }
            },
            line = annotation.line?.takeIf { place(it.fen) == place(fen) },
        )
        return drawn.takeUnless { it.arrows.isEmpty() && it.squares.isEmpty() && it.line == null }
    }

    /**
     * "19.Qd2 Rxf5 20.Bxf5" is a line: only its first move is played from the board. A number has to be the board's own. A
     * move that the sentence does not write out counts.
     */
    fun isPlayed(san: String, sentence: String, chess: Chess): Boolean {
        val parts = MoveProse.parts(sentence, pawnMoves = setOf(san))
        val named = parts.indices.filter { parts[it].san == san }
        return named.isEmpty() || named.any { index ->
            val before = parts.getOrNull(index - 1)
            val follows = before?.san != null || before != null && before.text.isBlank() && parts.getOrNull(index - 2)?.san != null
            val number = MoveProse.numberOf(parts[index].text)
            !follows && (number == null || number == (chess.fullmoves to chess.turn))
        }
    }

    /** The first four fields: a position without its counters. */
    private fun place(fen: String): List<String> = fen.split(' ').take(4)
}
