package tech.playchess.replaychess.core.chess.game

import tech.playchess.replaychess.core.chess.bot.BotManners
import tech.playchess.replaychess.core.chess.bot.HintProgress
import tech.playchess.replaychess.core.chess.clock.Clocks
import tech.playchess.replaychess.core.chess.clock.MoveClock
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.flagOutcome
import tech.playchess.replaychess.core.chess.rules.isPromotionMove
import kotlin.math.max
import kotlin.math.min

/** What the server says about a bot game when it opens: the fields of `GameSnapshot` the runner needs. */
data class LocalGameStart(
    val ref: String,
    val startFen: String,
    /** The player's colour; the bot has the other one. */
    val human: Side,
    /** Null: untimed. */
    val timeControl: TimeControl?,
    val moves: List<String> = emptyList(),
    val clocksMillis: List<Long> = emptyList(),
    /** Both clocks as the server knows them; null: the initial time. Only the two values count. */
    val clocks: Clocks? = null,
    /** What is left of the study phase of a legend game; null when there is none. */
    val studyMillis: Long? = null,
    /** The server's `rev`: a journal with a higher one is newer. */
    val rev: Int = 0,
    /** Set when the game is over. */
    val result: GameResult? = null,
)

data class GameResult(
    val end: GameEnd,
    /** The absolute ply of the last position. */
    val ply: Int,
    val endedAt: Long,
) {
    val method: EndMethod get() = end.method
    val winner: Side? get() = end.winner
}

enum class LocalPhase { STUDY, PLAYING, ENDED }

/** Why the runner refuses something. */
enum class Refusal { NOT_YOUR_TURN, ILLEGAL, PROMOTION_REQUIRED, ENDED, NOT_ALLOWED, STUDY }

sealed interface LocalOutcome {
    /** [move] is null when no move was made: a resignation, an answer to an offer, a flag that fell before the move. */
    data class Done(val game: LocalGame, val move: Move? = null) : LocalOutcome

    data class Refused(val reason: Refusal) : LocalOutcome

    val gameOrNull: LocalGame? get() = (this as? Done)?.game
}

/**
 * A game against the bot, played on this phone: rules, clocks, ends, undo, draw offers and the journal. It never changes;
 * every step gives a new game, and the caller owns the timers, the engine and the storage. All times are milliseconds of
 * one clock that the caller reads: `now`. It must not jump when the user sets the phone's clock.
 *
 * The clocks start after two plies. The clock of the player to move stands still while the app is hidden.
 */
data class LocalGame(
    val ref: String,
    val human: Side,
    val timeControl: TimeControl?,
    val line: GameLine,
    /** What the mover had left after each ply; empty in an untimed game. */
    val clocksMillis: List<Long>,
    /** Zeros in an untimed game. */
    val clocks: Clocks,
    val phase: LocalPhase,
    /** When the study phase is over. */
    val studyEndsAt: Long?,
    /** The absolute ply at which the player offered a draw that is not answered yet. */
    val drawOfferPly: Int?,
    /** The player may offer a draw from this absolute ply on. */
    val canOfferAtPly: Int,
    val result: GameResult?,
    /** Goes up with every move, undo and new hint; an end does not change it. */
    val rev: Int,
    val assists: Assists,
    val startedAt: Long,
    /** The clocks before each ply, for undo. */
    val clocksBefore: List<Clocks>,
    /** Set while the app is hidden and a clock stands still. */
    val pausedSince: Long?,
    val hint: HintProgress?,
) {
    val bot: Side get() = human.opposite
    val turn: Side get() = line.turn
    val plies: Int get() = line.size
    val hasEnded: Boolean get() = phase == LocalPhase.ENDED
    val isHumanTurn: Boolean get() = phase == LocalPhase.PLAYING && turn == human

    /** The bot is to move, in a game that runs. */
    val isBotTurn: Boolean get() = phase == LocalPhase.PLAYING && turn == bot && pausedSince == null

    /** What the bot has left at [now], for its think delay; null in an untimed game. */
    fun botMillis(now: Long): Long? = if (timeControl == null) null else settledClocks(now).remainingRaw(bot, now)

    fun playHuman(uci: String, now: Long): LocalOutcome = play(human, uci, now)

    fun playBot(uci: String, now: Long): LocalOutcome = play(bot, uci, now)

    private fun play(side: Side, uci: String, now: Long): LocalOutcome {
        if (hasEnded) return LocalOutcome.Refused(Refusal.ENDED)
        if (phase == LocalPhase.STUDY) return LocalOutcome.Refused(Refusal.STUDY)
        if (turn != side) return LocalOutcome.Refused(Refusal.NOT_YOUR_TURN)
        val move = UciMove.parse(uci) ?: return LocalOutcome.Refused(Refusal.ILLEGAL)
        if (move.promotion == null && isPromotionMove(line.fen, move.from, move.to)) {
            return LocalOutcome.Refused(Refusal.PROMOTION_REQUIRED)
        }
        val before = settledClocks(now)
        var after = before
        var clock: Long? = null
        if (timeControl != null && plies >= 2) {
            val control = timeControl
            when (val charge = MoveClock.charge(before, side, now, control.initialMillis, control.incrementMillis)) {
                // A move that comes after the flag loses on time, whatever the move is.
                is MoveClock.Charge.Flagged -> return LocalOutcome.Done(copy(clocks = before).flagged(side, now))
                is MoveClock.Charge.Paid -> {
                    after = charge.clocks
                    clock = charge.clockMillis
                }
            }
        } else if (timeControl != null) {
            clock = before[side]
        }
        val next = line.play(move) ?: return LocalOutcome.Refused(Refusal.ILLEGAL)
        if (timeControl != null && next.size == 2) after = after.started(next.turn, now)
        val game = copy(
            line = next,
            clocksMillis = if (clock == null) clocksMillis else clocksMillis + clock,
            clocks = after,
            drawOfferPly = null,
            rev = rev + 1,
            clocksBefore = clocksBefore + before,
            pausedSince = null,
        )
        return LocalOutcome.Done(next.end?.let { game.ended(it, now) } ?: game, next.lastMove)
    }

    private fun flagged(side: Side, now: Long): LocalGame =
        copy(clocks = clocks.with(side, 0).copy(at = now)).ended(flagOutcome(line.fen, side), now)

    private fun ended(end: GameEnd, now: Long): LocalGame = copy(
        phase = LocalPhase.ENDED,
        clocks = if (clocks.running == null) clocks.copy(at = now) else clocks.stopped(now),
        studyEndsAt = null,
        drawOfferPly = null,
        result = GameResult(end, line.ply, now),
        pausedSince = null,
    )

    // Study phase of a legend game

    /** "I'm Ready", or the time is over. */
    fun endStudy(): LocalGame =
        if (phase == LocalPhase.STUDY) copy(phase = LocalPhase.PLAYING, studyEndsAt = null) else this

    // Time

    /** When to call [tick]: the end of the study phase, or a little after the running clock is empty. */
    val nextTickAt: Long?
        get() = when {
            phase == LocalPhase.STUDY -> studyEndsAt
            phase == LocalPhase.ENDED || pausedSince != null || timeControl == null -> null
            else -> clocks.flagAt?.plus(FLAG_SLACK_MILLIS)
        }

    /** The game after time has passed: the study phase ends, or a clock is empty. The same game when nothing happened. */
    fun tick(now: Long): LocalGame {
        if (phase == LocalPhase.STUDY && studyEndsAt != null && now >= studyEndsAt) return endStudy()
        if (hasEnded || pausedSince != null || timeControl == null) return this
        val running = clocks.running ?: return this
        return if (clocks.remainingRaw(running, now) > 0) this else flagged(running, now)
    }

    /** The app is hidden: the running clock stands still, and the bot must not move. */
    fun hide(now: Long): LocalGame =
        if (hasEnded || pausedSince != null || clocks.running == null) this else copy(pausedSince = now)

    fun show(now: Long): LocalGame =
        if (pausedSince == null) this else copy(clocks = settledClocks(now), pausedSince = null)

    /** The clocks without the time the app was hidden. */
    private fun settledClocks(now: Long): Clocks =
        if (pausedSince == null) clocks else clocks.copy(at = clocks.at + (now - pausedSince))

    // Ends that are not on the board

    fun resign(now: Long): LocalOutcome =
        if (hasEnded) refusedEnded else LocalOutcome.Done(endNow(GameEnd(EndMethod.RESIGNATION, bot), now))

    /** Only before the second ply; the game then has no result. */
    fun abort(now: Long): LocalOutcome = when {
        hasEnded -> refusedEnded
        plies >= 2 -> LocalOutcome.Refused(Refusal.NOT_ALLOWED)
        else -> LocalOutcome.Done(endNow(GameEnd(EndMethod.ABORTED, null), now))
    }

    private fun endNow(end: GameEnd, now: Long): LocalGame = copy(clocks = settledClocks(now)).ended(end, now)

    /** Whether the bot listens to a draw offer now. When not, and [plies] is 2 or more, see [canOfferAtPly]. */
    val canOfferDraw: Boolean
        get() = phase == LocalPhase.PLAYING && drawOfferPly == null && BotManners.canOfferDraw(plies) && line.ply >= canOfferAtPly

    fun offerDraw(): LocalOutcome = when {
        hasEnded -> refusedEnded
        !canOfferDraw -> LocalOutcome.Refused(Refusal.NOT_ALLOWED)
        else -> LocalOutcome.Done(copy(drawOfferPly = line.ply))
    }

    /** The bot's answer. A refusal starts the wait before the next offer. */
    fun answerDraw(accepted: Boolean, now: Long): LocalOutcome = when {
        hasEnded -> refusedEnded
        accepted -> LocalOutcome.Done(endNow(GameEnd(EndMethod.AGREEMENT, null), now))
        else -> LocalOutcome.Done(
            copy(
                drawOfferPly = null,
                canOfferAtPly = drawOfferPly?.plus(BotManners.DRAW_COOLDOWN_PLIES) ?: canOfferAtPly,
            ),
        )
    }

    // Undo and hints

    data class Undone(
        val game: LocalGame,
        /** The moves taken back, oldest first. */
        val moves: List<Move>,
        /** The absolute ply of the first of them, 1 for White's first move. */
        val firstPly: Int,
    ) {
        /** "Took back 11.Bxb5+ and 11…Nbd7." */
        val text: String get() = MoveText.tookBack(moves.map { it.san }, firstPly)
    }

    /**
     * Takes back the player's last move, and the bot's reply when there is one. The clocks go back too. Null when there is
     * nothing to take back.
     */
    fun undo(now: Long, isBotThinking: Boolean = turn == bot): Undone? {
        if (hasEnded) return null
        val count = if (isBotThinking || turn != human) 1 else 2
        val keep = plies - count
        if (keep < 0 || line.moves[keep].side != human) return null
        val restored = clocksBefore.getOrElse(keep) { clocks }
        val game = copy(
            line = line.takeBack(count),
            clocksMillis = clocksMillis.take(keep),
            clocks = if (timeControl == null) clocks else restored.started(if (keep >= 2) human else null, now),
            drawOfferPly = null,
            rev = rev + 1,
            assists = assists.copy(undos = assists.undos + 1),
            clocksBefore = clocksBefore.take(keep),
            pausedSince = null,
        )
        return Undone(game, line.moves.drop(keep), line.startPly + keep + 1)
    }

    /** A new hint level was shown for this position. */
    fun hintShown(level: Int): LocalGame = copy(
        rev = rev + 1,
        assists = assists.copy(hints = assists.hints + 1),
        hint = hint?.shown(line.fen, level) ?: HintProgress("", 0).shown(line.fen, level),
    )

    // What is stored and sent

    /** What to store on the phone after every change and when the app is hidden. */
    fun journal(now: Long): BotJournal {
        val clocks = settledClocks(now)
        return BotJournal(
            rev = rev,
            moves = line.ucis,
            clocksMs = clocksMillis,
            startedAt = startedAt,
            assists = assists,
            updatedAt = now,
            running = clocks.running?.takeUnless { hasEnded }
                ?.let { BotJournal.Running(it, plies, clocks.remaining(it, now)) },
            pendingComplete = completeBody(now),
        )
    }

    /** The body of `POST /api/games/{ref}/complete`; null while the game runs. */
    fun completeBody(now: Long): CompleteBody? {
        val result = result?.takeIf { hasEnded } ?: return null
        return CompleteBody(
            rev = rev,
            moves = line.ucis,
            clocksMs = clocksMillis,
            result = ClaimedResult.of(result.end),
            method = result.method,
            assists = assists,
            endedAtClient = now,
            finalClocksMs = if (timeControl == null) null else FinalClocks(max(0, clocks.white), max(0, clocks.black)),
        )
    }

    /** The body of `POST /api/games/{ref}/checkpoint`. */
    fun checkpointBody(): CheckpointBody =
        CheckpointBody(rev = max(1, rev), moves = line.ucis, clocksMs = clocksMillis, assists = assists)

    companion object {
        /** The flag is checked this long after the clock is empty, so that the check never comes too early. */
        private const val FLAG_SLACK_MILLIS = 20L

        /** A checkpoint goes to the server when this many plies were played since the last one. */
        const val CHECKPOINT_PLIES = 10

        private val refusedEnded = LocalOutcome.Refused(Refusal.ENDED)

        /** The game as the server has it; null when its moves cannot be played. */
        fun start(start: LocalGameStart, now: Long): LocalGame? {
            val line = GameLine.replay(start.startFen, start.moves).lineOrNull ?: return null
            val isStudy = start.studyMillis != null && start.moves.isEmpty() && start.result == null
            val known = start.clocks ?: Clocks.initial(start.timeControl?.initialMillis ?: 0, now)
            val runs = start.timeControl != null && start.result == null && line.size >= 2
            return LocalGame(
                ref = start.ref,
                human = start.human,
                timeControl = start.timeControl,
                line = line,
                clocksMillis = start.clocksMillis,
                clocks = if (start.timeControl == null) Clocks.initial(0, now) else known.started(line.turn.takeIf { runs }, now),
                phase = when {
                    start.result != null -> LocalPhase.ENDED
                    isStudy -> LocalPhase.STUDY
                    else -> LocalPhase.PLAYING
                },
                studyEndsAt = if (isStudy) now + max(0, start.studyMillis) else null,
                drawOfferPly = null,
                canOfferAtPly = 0,
                result = start.result,
                rev = start.rev,
                assists = Assists(),
                startedAt = now,
                clocksBefore = clocksBefore(line, start.timeControl, start.clocksMillis, now),
                pausedSince = null,
                hint = null,
            )
        }

        /** The game as this phone stored it; null when its moves cannot be played. See [BotJournal.isNewerThan]. */
        fun resume(start: LocalGameStart, journal: BotJournal, now: Long): LocalGame? {
            val fresh = start(start.copy(moves = emptyList(), clocksMillis = emptyList(), result = null), now) ?: return null
            val line = GameLine.replay(start.startFen, journal.moves).lineOrNull ?: return null
            var clocks = fresh.clocks
            if (start.timeControl != null) {
                val turn = line.turn.takeIf { line.size >= 2 }
                clocks = clocksAt(line, line.size, start.timeControl, journal.clocksMs, now).started(turn, now)
                // The time spent on this turn stays spent; the time the app was away does not count.
                val running = journal.running
                if (running != null && running.side == turn && running.ply == line.size) {
                    clocks = clocks.with(turn, min(clocks[turn], running.ms))
                }
            }
            val game = fresh.copy(
                line = line,
                clocksMillis = journal.clocksMs,
                clocks = clocks,
                phase = if (line.size > 0) LocalPhase.PLAYING else fresh.phase,
                studyEndsAt = if (line.size > 0) null else fresh.studyEndsAt,
                rev = journal.rev,
                assists = journal.assists,
                startedAt = journal.startedAt,
                clocksBefore = clocksBefore(line, start.timeControl, journal.clocksMs, now),
            )
            val complete = journal.pendingComplete ?: return game
            val ended = game.ended(GameEnd(complete.method, complete.result.winner), complete.endedAtClient)
            val final = complete.finalClocksMs ?: return ended
            return ended.copy(clocks = Clocks(final.w, final.b, null, now))
        }

        private fun clocksBefore(line: GameLine, control: TimeControl?, clocksMillis: List<Long>, now: Long): List<Clocks> =
            List(line.size) { if (control == null) Clocks.initial(0, now) else clocksAt(line, it, control, clocksMillis, now) }

        /** Before ply [index] a side has what its last move left it, or the initial time. */
        private fun clocksAt(line: GameLine, index: Int, control: TimeControl, clocksMillis: List<Long>, now: Long): Clocks {
            fun last(side: Side): Long =
                (min(index, clocksMillis.size) - 1 downTo 0).firstOrNull { line.moves[it].side == side }
                    ?.let(clocksMillis::get) ?: control.initialMillis
            return Clocks(last(Side.WHITE), last(Side.BLACK), null, now)
        }
    }
}
