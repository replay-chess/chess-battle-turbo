package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.chessOrNull

enum class ExerciseKind {
    /** A move the player got wrong in a game. */
    MISTAKE,

    /** A moment of a review: more than one move can be right. */
    REVIEW_POSITION,

    /** From the puzzle catalogue; the only kind that moves the puzzle rating. */
    PUZZLE,
}

/** One position to solve, as far as the board and its rules need it. */
data class Exercise(
    val id: String,
    val kind: ExerciseKind,
    /** Where the board starts: before the [setup] move. */
    val fen: String,
    /** The opponent's move that the board plays first. */
    val setup: String? = null,
    /** The player's moves and the answers, in turn. */
    val solution: List<String>,
    /** Other first moves that are right. */
    val accept: List<String> = emptyList(),
    /** The move that led to [fen]. */
    val lastMove: Pair<Square, Square>? = null,
    val rating: Int? = null,
    /** The move the player chose in the game. */
    val gameMove: String? = null,
    val words: ExerciseWords = ExerciseWords(),
    /** False in practice: the grade changes nothing, so the item does not come back either. */
    val isScheduled: Boolean = true,
    /** The copy that comes back after Again. */
    val isSecondPass: Boolean = false,
    /** The item this app made the copy from; null for everything that came from the server. */
    val copyOf: String? = null,
)

data class ExerciseWords(
    val hint: String = "",
    /** By the player's own moves: 0 is the first. */
    val stepHints: List<String> = emptyList(),
    val correct: String = "",
    /** For [Exercise.gameMove] played again. */
    val wrongGameMove: String? = null,
    val isVerified: Boolean = false,
)

enum class Verdict { BEST, ACCEPTED, WRONG }

/** An [Exercise] whose moves were all checked, so that a move is judged at once and without the network. */
class PreparedExercise private constructor(
    val exercise: Exercise,
    val setup: PlayedMove?,
    /** The position to solve. */
    val baseFen: String,
    /** The solution from [baseFen]: the player's move, the answer, the player's move … Never empty. */
    val line: List<PlayedMove>,
    /** Legal first moves that are right besides the solution. */
    val accept: Set<String>,
) {
    /** The side of the player. */
    val side: Side = line.first().move.side

    /** The position before the move [ply] of the solution. */
    fun fenBefore(ply: Int): String = stepBefore(ply)?.fen ?: baseFen

    /** The move on the board before the move [ply] of the solution: null at the start of an exercise without a setup move. */
    fun lastMoveBefore(ply: Int): PlayedMove? = stepBefore(ply) ?: setup

    private fun stepBefore(ply: Int): PlayedMove? = if (ply <= 0) null else line[minOf(ply, line.size) - 1]

    /** Judges the player's move at [ply], an even number. */
    fun judge(ply: Int, uci: String): Verdict {
        val played = uci.trim().lowercase()
        val expected = line.getOrNull(ply) ?: return Verdict.WRONG
        return when {
            played == expected.uci -> Verdict.BEST
            ply == 0 && played in accept -> Verdict.ACCEPTED
            expected.move.isMate && Mates.givesMate(fenBefore(ply), played) -> Verdict.ACCEPTED
            else -> Verdict.WRONG
        }
    }

    companion object {
        /**
         * Null when [exercise] is broken: the position cannot be read or a move of it is not legal. The runner skips it,
         * says "Skipped a position we couldn't load." and reports it. An [Exercise.accept] that is not legal is only dropped.
         */
        fun of(exercise: Exercise): PreparedExercise? {
            val chess: Chess = chessOrNull(exercise.fen) ?: return null
            val setup = exercise.setup?.let { PlayedMove.of(exercise.fen, it) ?: return null }
            val baseFen = setup?.fen ?: exercise.fen
            val line = PlayedMove.line(baseFen, exercise.solution)
            if (line.isEmpty() || line.size != exercise.solution.size) return null
            if (setup != null) chess.play(setup.uci)
            val legal = chess.legalUciMoves().mapTo(HashSet()) { it.uci }
            val accept = exercise.accept.map { it.trim().lowercase() }.filter { it != line.first().uci && it in legal }.toSet()
            return PreparedExercise(exercise, setup, baseFen, line, accept)
        }
    }
}
