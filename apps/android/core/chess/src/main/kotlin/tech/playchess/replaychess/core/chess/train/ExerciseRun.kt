package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.PlayedMove

enum class ExercisePhase {
    /** The opponent's last move is about to be played. */
    SETUP,

    /** The player's turn. */
    SOLVE,

    /** The right move is on the board and the answer is about to be played. */
    REPLY,

    /** A wrong move is on the board until "Try Again" or "Solution". */
    WRONG,

    /** The solution plays itself. */
    SOLUTION,

    /** Solved or shown: waiting for a grade. */
    GRADED,
}

sealed interface ExerciseEvent {
    /** The player's move. */
    data class Play(val uci: String) : ExerciseEvent

    /** First the piece, then the arrow. */
    data object Hint : ExerciseEvent

    data object Retry : ExerciseEvent

    data object ShowSolution : ExerciseEvent

    /** The time of [ExerciseRun.timer] is over. */
    data object Tick : ExerciseEvent
}

/**
 * How far an exercise is. It never changes: [after] gives the next state, and the same object when the event has no meaning
 * now. Send [ExerciseEvent.Tick] when [timer] milliseconds have passed in this state.
 */
data class ExerciseRun(
    val phase: ExercisePhase,
    /** Moves of the solution on the board. */
    val ply: Int = 0,
    /** 0 to 2, for the whole exercise. */
    val hints: Int = 0,
    val wrongs: Int = 0,
    /** The first [MAX_WRONG_MOVES] of them. */
    val wrongMoves: List<String> = emptyList(),
    /** The wrong move on the board. */
    val wrong: PlayedMove? = null,
    /** The solution was shown. */
    val shown: Boolean = false,
    /** The move that solved it, when it is not the one of the solution. */
    val accepted: PlayedMove? = null,
) {
    val isPlayersTurn: Boolean get() = phase == ExercisePhase.SOLVE && ply % 2 == 0

    val isGraded: Boolean get() = phase == ExercisePhase.GRADED

    /** Until then nothing on the screen may name the best move or what the game move cost. A hint is not a try. */
    val hasTried: Boolean get() = isGraded || ply > 0 || wrongs > 0 || shown

    /** Milliseconds until [ExerciseEvent.Tick]; null when the player has to do something. */
    val timer: Long?
        get() = when (phase) {
            ExercisePhase.SETUP -> SETUP_MILLIS
            ExercisePhase.REPLY -> REPLY_MILLIS
            ExercisePhase.SOLUTION -> SOLUTION_MILLIS
            else -> null
        }

    fun flags(kind: ExerciseKind): SolveFlags =
        SolveFlags(shown, wrongs, hints, acceptedNonBest = accepted != null && kind == ExerciseKind.REVIEW_POSITION)

    fun after(event: ExerciseEvent, prepared: PreparedExercise): ExerciseRun = when (event) {
        is ExerciseEvent.Play -> played(event.uci, prepared)
        ExerciseEvent.Hint -> if (phase == ExercisePhase.SOLVE && hints < 2) copy(hints = hints + 1) else this
        ExerciseEvent.Retry -> if (phase == ExercisePhase.WRONG) copy(phase = ExercisePhase.SOLVE, wrong = null) else this
        ExerciseEvent.ShowSolution -> when (phase) {
            ExercisePhase.SOLVE, ExercisePhase.WRONG, ExercisePhase.REPLY ->
                copy(phase = ExercisePhase.SOLUTION, shown = true, wrong = null)

            else -> this
        }

        ExerciseEvent.Tick -> when (phase) {
            ExercisePhase.SETUP -> copy(phase = ExercisePhase.SOLVE)
            ExercisePhase.REPLY -> step(prepared, ExercisePhase.SOLVE)
            ExercisePhase.SOLUTION -> step(prepared, ExercisePhase.SOLUTION)
            else -> this
        }
    }

    private fun played(uci: String, prepared: PreparedExercise): ExerciseRun {
        if (!isPlayersTurn) return this
        return when (prepared.judge(ply, uci)) {
            Verdict.BEST -> step(prepared, ExercisePhase.REPLY)
            // It ends the exercise where it was played: at the first move, or with a mate later on.
            Verdict.ACCEPTED ->
                copy(phase = ExercisePhase.GRADED, ply = ply + 1, accepted = PlayedMove.of(prepared.fenBefore(ply), uci))

            Verdict.WRONG -> {
                val move = PlayedMove.of(prepared.fenBefore(ply), uci) ?: return this
                copy(
                    phase = ExercisePhase.WRONG,
                    wrongs = wrongs + 1,
                    wrongMoves = if (wrongMoves.size < MAX_WRONG_MOVES) wrongMoves + move.uci else wrongMoves,
                    wrong = move,
                )
            }
        }
    }

    /** One move of the solution further, to [next] or, after the last one, to the grade. */
    private fun step(prepared: PreparedExercise, next: ExercisePhase): ExerciseRun =
        if (ply + 1 >= prepared.line.size) {
            copy(phase = ExercisePhase.GRADED, ply = prepared.line.size)
        } else {
            copy(phase = next, ply = ply + 1)
        }

    companion object {
        const val SETUP_MILLIS = 400L
        const val REPLY_MILLIS = 450L
        const val SOLUTION_MILLIS = 600L

        /** The server takes no more of them. */
        const val MAX_WRONG_MOVES = 10

        fun start(prepared: PreparedExercise): ExerciseRun =
            ExerciseRun(if (prepared.setup != null) ExercisePhase.SETUP else ExercisePhase.SOLVE)
    }
}
