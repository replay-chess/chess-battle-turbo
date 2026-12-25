package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove

/** What a finished drill reports. [shown] counts the moves the player asked for. */
data class DrillScore(val mistakes: Int, val shown: Int, val timeMillis: Long) {
    private val isClean: Boolean get() = mistakes == 0 && shown == 0

    /** For a line inside a training session. */
    val suggested: TrainGrade get() = if (isClean) TrainGrade.GOOD else TrainGrade.AGAIN

    val note: String
        get() {
            if (isClean) return "Clean run. Good is suggested."
            val parts = listOf(mistakes to "wrong", shown to "shown").filter { it.first > 0 }
            return parts.joinToString(" and ") { (n, what) -> "$n $what ${if (n == 1) "move" else "moves"}" } + ". Again is suggested."
        }
}

/**
 * One run through an [OpeningLine]. The player makes the moves of one side, the other side answers by itself, and a wrong move
 * goes back after a moment. It never changes: every function gives the next state. Call [tick] when [timer] milliseconds have
 * passed in this state.
 */
data class DrillRun(
    val line: OpeningLine,
    /** Moves of the line on the board. */
    val ply: Int = 0,
    /** After a transposition it differs from the line in its move counters. */
    val fen: String = line.startFen,
    val lastMove: Pair<Square, Square>? = null,
    /** The wrong move on the board. */
    val wrong: PlayedMove? = null,
    /** Why the last wrong move was wrong. It stays until the player's next action. */
    val notice: String? = null,
    /** "Show the Move" was used for this move. */
    val isShown: Boolean = false,
    val mistakes: Int = 0,
    private val shownPlies: Set<Int> = emptySet(),
    private val startedAt: Long,
    private val finishedAt: Long? = null,
) {
    val isComplete: Boolean get() = ply >= line.steps.size

    val isPlayersTurn: Boolean get() = !isComplete && wrong == null && line.isPlayersPly(ply)

    val mover: Side? get() = line.side.takeIf { isPlayersTurn }

    val timer: Long?
        get() = when {
            wrong != null -> WRONG_MILLIS
            isComplete || isPlayersTurn -> null
            else -> REPLY_MILLIS
        }

    /** The move of the line, once the player asked for it. */
    val arrow: Pair<Square, Square>? get() = if (isShown && !isComplete) squaresOf(line.steps[ply].uci) else null

    val idea: String get() = line.ideaAfter(ply)

    /** "2 of 5 White moves". */
    val progress: String
        get() {
            val total = line.steps.indices.count(line::isPlayersPly)
            val done = (0 until ply).count(line::isPlayersPly)
            return "$done of $total ${line.side.label} ${if (total == 1) "move" else "moves"}"
        }

    /** Null until the line is complete. */
    val score: DrillScore?
        get() = finishedAt?.let { DrillScore(mistakes, shownPlies.size, (it - startedAt).coerceIn(0, MAX_TIME_MILLIS)) }

    fun play(uci: String, now: Long): DrillRun {
        if (!isPlayersTurn) return this
        val move = PlayedMove.of(fen, uci) ?: return this
        if (DrillVerdict.of(move, line.steps[ply]).isAccepted) return moved(move.fen, move.from to move.to, now).copy(notice = null)
        val idea = line.ideas.getOrNull(ply)
        val notice = "${move.san} is a fine move, but it isn't the ${line.shortName}." + if (idea.isNullOrEmpty()) "" else " $idea"
        return copy(wrong = move, notice = notice, mistakes = mistakes + 1)
    }

    /** Draws the move of the line. It counts once for each move. */
    fun showMove(): DrillRun = if (isPlayersTurn) copy(isShown = true, notice = null, shownPlies = shownPlies + ply) else this

    fun tick(now: Long): DrillRun = when {
        wrong != null -> copy(wrong = null)
        isComplete || isPlayersTurn -> this
        else -> line.steps[ply].let { moved(it.fen, squaresOf(it.uci), now) }
    }

    private fun moved(fen: String, squares: Pair<Square, Square>?, now: Long): DrillRun = copy(
        ply = ply + 1,
        fen = fen,
        lastMove = squares,
        isShown = false,
        finishedAt = if (ply + 1 >= line.steps.size) now else null,
    )

    companion object {
        const val REPLY_MILLIS = 400L
        const val WRONG_MILLIS = 600L
        private const val MAX_TIME_MILLIS = 4 * 3_600_000L

        fun start(line: OpeningLine, now: Long): DrillRun = DrillRun(line, startedAt = now)

        private fun squaresOf(uci: String): Pair<Square, Square>? = UciMove.parse(uci.lowercase())?.let { it.from to it.to }
    }
}
