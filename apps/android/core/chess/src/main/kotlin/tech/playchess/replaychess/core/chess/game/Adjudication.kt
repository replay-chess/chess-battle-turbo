package tech.playchess.replaychess.core.chess.game

import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.chess.rules.flagOutcome
import kotlin.math.max

/**
 * The server's check of a finished bot game. The app runs it before `complete` in debug builds: a body that fails here is
 * a mistake in the app, and the server would refuse it.
 */
data class Adjudication(
    val startFen: String,
    val moves: List<String>,
    val clocksMillis: List<Long>,
    val timeControl: TimeControl?,
    val human: Side,
    val result: ClaimedResult,
    val method: EndMethod,
    /** The time since the game started. Without it nobody believes that the bot ran out of time. */
    val elapsedMillis: Long? = null,
    /** What the side that lost on time had left, when it is known. */
    val flagRemainingMillis: Long? = null,
) {
    sealed interface Verdict {
        data class Accepted(val end: GameEnd, val line: GameLine) : Verdict

        /** [ply] counts from 1 when it is about one move. */
        data class Refused(val reason: Reason, val ply: Int? = null) : Verdict
    }

    enum class Reason {
        ILLEGAL_MOVE,
        TERMINAL_BEFORE_END,
        BOARD_MISMATCH,
        WINNER_MISMATCH,
        BOT_RESIGNED,
        UNTIMED_TIMEOUT,
        TIMEOUT_CLOCK,
        TOO_FEW_PLIES,
        TOO_MANY_PLIES,
        NOT_CLAIMABLE,
        CLOCK_LENGTH,
        CLOCK_RANGE,
        CLOCK_INCREASE,
    }

    private val claimed get() = GameEnd(method, result.winner)

    fun verdict(): Verdict {
        var line = try {
            GameLine.start(startFen)
        } catch (_: IllegalArgumentException) {
            return Verdict.Refused(Reason.ILLEGAL_MOVE, 0)
        }
        moves.forEachIndexed { index, uci ->
            if (line.end != null) return Verdict.Refused(Reason.TERMINAL_BEFORE_END, index)
            line = line.play(uci) ?: return Verdict.Refused(Reason.ILLEGAL_MOVE, index + 1)
        }
        clockProblem()?.let { return it }
        val onBoard = line.end
        val problem = when {
            onBoard != null -> mismatch(onBoard)
            method.isOnBoard -> Reason.BOARD_MISMATCH
            else -> claimProblem(line)
        }
        return if (problem == null) Verdict.Accepted(claimed, line) else Verdict.Refused(problem)
    }

    private fun mismatch(expected: GameEnd): Reason? = when {
        method != expected.method -> Reason.BOARD_MISMATCH
        result != ClaimedResult.of(expected) -> Reason.WINNER_MISMATCH
        else -> null
    }

    private fun claimProblem(line: GameLine): Reason? = when (method) {
        EndMethod.RESIGNATION -> when (result.winner) {
            human.opposite -> null
            human -> Reason.BOT_RESIGNED
            else -> Reason.WINNER_MISMATCH
        }
        EndMethod.TIMEOUT, EndMethod.TIMEOUT_VS_INSUFFICIENT -> timeoutProblem(line)
        EndMethod.AGREEMENT -> when {
            moves.size < 2 -> Reason.TOO_FEW_PLIES
            result != ClaimedResult.DRAW -> Reason.WINNER_MISMATCH
            else -> null
        }
        EndMethod.ABORTED -> when {
            moves.size >= 2 -> Reason.TOO_MANY_PLIES
            result != ClaimedResult.ABORTED -> Reason.WINNER_MISMATCH
            else -> null
        }
        else -> Reason.NOT_CLAIMABLE
    }

    private fun timeoutProblem(line: GameLine): Reason? {
        if (timeControl == null) return Reason.UNTIMED_TIMEOUT
        mismatch(flagOutcome(line.fen, line.turn))?.let { return it }
        if (flagRemainingMillis != null && flagRemainingMillis >= TIMEOUT_MAX_MILLIS) return Reason.TIMEOUT_CLOCK
        val isBot = line.turn != human
        return if (isBot && leastBotMillis(line, timeControl) >= TIMEOUT_MAX_MILLIS) Reason.TIMEOUT_CLOCK else null
    }

    /** The bot had at least this much left, going by the time since the start and by what the player used of it. */
    private fun leastBotMillis(line: GameLine, control: TimeControl): Long {
        if (elapsedMillis == null) return Long.MAX_VALUE
        val last = clocksMillis.indices.lastOrNull { line.moves[it].side == human }?.let(clocksMillis::get)
        val humanSpent = max(0, control.initialMillis - (last ?: control.initialMillis))
        return control.initialMillis - max(0, elapsedMillis - humanSpent)
    }

    private fun clockProblem(): Verdict.Refused? {
        if (timeControl == null) return if (clocksMillis.isEmpty()) null else Verdict.Refused(Reason.CLOCK_LENGTH)
        if (clocksMillis.isEmpty()) return null
        if (clocksMillis.size != moves.size) return Verdict.Refused(Reason.CLOCK_LENGTH)
        val most = timeControl.initialMillis + timeControl.incrementMillis * moves.size
        clocksMillis.forEachIndexed { index, clock ->
            if (clock !in 0..most) return Verdict.Refused(Reason.CLOCK_RANGE, index + 1)
            val before = clocksMillis.getOrNull(index - 2) ?: timeControl.initialMillis
            if (clock > before + timeControl.incrementMillis + CLOCK_TOLERANCE_MILLIS) {
                return Verdict.Refused(Reason.CLOCK_INCREASE, index + 1)
            }
        }
        return null
    }

    companion object {
        private const val CLOCK_TOLERANCE_MILLIS = 50L
        private const val TIMEOUT_MAX_MILLIS = 1_000L

        /** The check of what [game] would send; null while it runs. */
        fun of(game: LocalGame, start: LocalGameStart, now: Long): Adjudication? {
            val body = game.completeBody(now) ?: return null
            return Adjudication(
                startFen = start.startFen,
                moves = body.moves,
                clocksMillis = body.clocksMs,
                timeControl = start.timeControl,
                human = start.human,
                result = body.result,
                method = body.method,
                elapsedMillis = now - game.startedAt,
            )
        }
    }
}
