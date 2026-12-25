package tech.playchess.replaychess.core.chess.rating

import kotlin.math.floor

/** The rating after a puzzle, before the server has confirmed it. [delta] is what "+12" shows. */
data class PuzzleRatingPreview(val next: GlickoState, val delta: Int) {
    /** The whole number on the screen. */
    val shown: Int get() = roundLikeWeb(next.rating)

    companion object {
        /** A puzzle is an opponent with this fixed deviation. */
        private const val PUZZLE_DEVIATION = 50.0

        /** [score] is the honest result of the solve (`SolveFlags.score`), never the grade the player picks. */
        fun of(state: GlickoState, puzzleRating: Int, score: Double): PuzzleRatingPreview {
            val opponent = GlickoResult(puzzleRating.toDouble(), PUZZLE_DEVIATION, score)
            val next = Glicko2.update(state, listOf(opponent), GlickoConfig.PUZZLE)
            return PuzzleRatingPreview(next, roundLikeWeb(next.rating) - roundLikeWeb(state.rating))
        }
    }
}

/** JavaScript's `Math.round`: halves go up. */
internal fun roundLikeWeb(x: Double): Int = floor(x + 0.5).toInt()
