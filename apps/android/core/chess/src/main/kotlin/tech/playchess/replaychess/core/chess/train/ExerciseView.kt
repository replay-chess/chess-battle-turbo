package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square

/** What a marked square means; [color] is 0xAARRGGBB. */
enum class ExerciseMark(val color: Long) {
    WRONG_FROM(0x73D2786E),
    WRONG_TO(0x8CD2786E),
    SOLVED(0x806EBB8C),
    SHOWN(0x7378A0D2),
}

/** The badge on the square of the last move, once the exercise is solved. */
enum class SolvedBadge(val label: String) { BEST("Best move"), GOOD("Good move") }

enum class CoachTone { IDLE, GOOD, BAD }

data class CoachLine(val text: String, val tone: CoachTone, val isVerified: Boolean)

/** What the board, the status line and the coach line show in one state of an exercise. */
data class ExerciseView(
    val fen: String,
    val lastMove: Pair<Square, Square>?,
    val checkSquare: Square?,
    val marks: Map<Square, ExerciseMark>,
    /** The piece to move, from the first hint on. */
    val hintRing: Square?,
    /** From the second hint on. */
    val hintArrow: Pair<Square, Square>?,
    val badge: Pair<Square, SolvedBadge>?,
    /** The side that may move now. */
    val mover: Side?,
    val status: String,
    val coach: CoachLine?,
    /** "Hint used · counts as Hard". */
    val hintNote: String?,
    /** "Hint", then "Show Arrow", then "Hint Used". */
    val hintLabel: String,
    val canHint: Boolean,
    val canShowSolution: Boolean,
    /** Null until it is solved or shown. */
    val suggested: TrainGrade?,
    val gradeNote: String?,
    /** The streak just went to 0. */
    val isStreakReset: Boolean,
) {
    companion object {
        /** 0xAARRGGBB. */
        const val HINT_RING_COLOR = 0xE60369A1
        const val HINT_ARROW_COLOR = 0xFF0369A1

        /** For a later move of an old item that has no hint of its own. */
        const val LATER_STEP_HINT = "Find the next move. Check every capture and every check first."

        fun of(prepared: PreparedExercise, run: ExerciseRun): ExerciseView {
            val exercise = prepared.exercise
            val flags = run.flags(exercise.kind)
            val move = onBoard(prepared, run)
            val hinted = prepared.line.getOrNull(run.ply).takeIf { run.phase == ExercisePhase.SOLVE }
            val solvedOn = move?.to.takeIf { run.isGraded }
            return ExerciseView(
                fen = fen(prepared, run),
                lastMove = move?.let { it.from to it.to } ?: exercise.lastMove,
                checkSquare = move?.checkSquare,
                marks = when {
                    run.wrong != null -> mapOf(run.wrong.from to ExerciseMark.WRONG_FROM, run.wrong.to to ExerciseMark.WRONG_TO)
                    solvedOn != null -> mapOf(solvedOn to if (run.shown) ExerciseMark.SHOWN else ExerciseMark.SOLVED)
                    else -> emptyMap()
                },
                hintRing = hinted?.from.takeIf { run.hints >= 1 },
                hintArrow = hinted?.let { it.from to it.to }.takeIf { run.hints >= 2 },
                badge = solvedOn.takeIf { !run.shown }?.let { it to if (run.accepted != null) SolvedBadge.GOOD else SolvedBadge.BEST },
                mover = prepared.side.takeIf { run.isPlayersTurn },
                status = status(prepared.side, run),
                coach = coach(exercise, run),
                hintNote = if (run.hints > 0) "Hint used · counts as Hard" else null,
                hintLabel = listOf("Hint", "Show Arrow", "Hint Used")[run.hints],
                canHint = run.isPlayersTurn && run.hints < 2,
                canShowSolution = run.phase == ExercisePhase.SOLVE || run.phase == ExercisePhase.WRONG ||
                    run.phase == ExercisePhase.REPLY,
                suggested = if (run.isGraded) flags.suggested else null,
                gradeNote = if (run.isGraded) flags.note(prepared.line.first().san) else null,
                isStreakReset = run.phase == ExercisePhase.WRONG || (run.isGraded && flags.isStreakReset),
            )
        }

        private fun fen(prepared: PreparedExercise, run: ExerciseRun): String = when {
            run.phase == ExercisePhase.SETUP -> prepared.exercise.fen
            else -> (run.wrong ?: run.accepted)?.fen ?: prepared.fenBefore(run.ply)
        }

        /** The last move of the position on the board, when this exercise played it. */
        private fun onBoard(prepared: PreparedExercise, run: ExerciseRun): PlayedMove? = when {
            run.phase == ExercisePhase.SETUP -> null
            else -> run.wrong ?: run.accepted ?: prepared.lastMoveBefore(run.ply)
        }

        private fun status(side: Side, run: ExerciseRun): String = when (run.phase) {
            ExercisePhase.SETUP -> "Watch the last move…"
            ExercisePhase.SOLVE -> "${if (run.ply > 0) "Keep going: " else ""}${side.label} to move"
            ExercisePhase.REPLY -> "Good. ${side.opposite.label} replies…"
            ExercisePhase.WRONG -> "Not quite."
            ExercisePhase.SOLUTION -> "Here is the solution"
            ExercisePhase.GRADED -> if (run.shown) "Solution shown" else "Correct."
        }

        private fun coach(exercise: Exercise, run: ExerciseRun): CoachLine? {
            val words = exercise.words
            return when (run.phase) {
                ExercisePhase.SETUP, ExercisePhase.REPLY -> null
                ExercisePhase.SOLVE -> {
                    if (run.hints == 0) return null
                    val hint = hintAt(words, run.ply)
                    if (run.hints < 2) hint else hint.copy(text = "${hint.text} The arrow shows the move.")
                }

                ExercisePhase.WRONG -> {
                    val isGameMove = run.ply == 0 && run.wrong != null && run.wrong.uci.equals(exercise.gameMove, ignoreCase = true)
                    if (isGameMove && words.wrongGameMove != null) {
                        CoachLine(words.wrongGameMove, CoachTone.BAD, words.isVerified)
                    } else {
                        CoachLine("Not the move. ${hintAt(words, run.ply).text}", CoachTone.BAD, isVerified = false)
                    }
                }

                ExercisePhase.SOLUTION -> CoachLine(words.correct, CoachTone.IDLE, words.isVerified)
                ExercisePhase.GRADED ->
                    CoachLine(words.correct, if (run.shown) CoachTone.IDLE else CoachTone.GOOD, words.isVerified)
            }
        }

        /** The hint for the player's move at [ply] of the solution. A later move never repeats the hint of the first one. */
        fun hintAt(words: ExerciseWords, ply: Int): CoachLine {
            val step = ply / 2
            if (step == 0) return CoachLine(words.hint, CoachTone.IDLE, words.isVerified)
            val later = words.stepHints.getOrNull(step)?.takeIf { it.isNotEmpty() }
            return CoachLine(later ?: LATER_STEP_HINT, CoachTone.IDLE, isVerified = later != null)
        }
    }
}
