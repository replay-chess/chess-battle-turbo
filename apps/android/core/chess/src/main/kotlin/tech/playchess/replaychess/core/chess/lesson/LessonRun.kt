package tech.playchess.replaychess.core.chess.lesson

import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.PlayedMove

enum class LessonPhase {
    /** Moves play, or wait for "Next". */
    WATCH,

    /** The player looks for the legend's move. */
    GUESS,

    /** A wrong move was tried; any number of tries is allowed. */
    WRONG,

    /** The legend's move is on the board. */
    ANSWERED,
    DONE,
}

enum class LessonSpeed(val factor: Double, val label: String) {
    NORMAL(1.0, "1×"),
    FAST(1.5, "1.5×"),
    FASTER(2.0, "2×"),
    ;

    /** Between two moves that play by themselves. */
    val stepMillis: Double get() = 2_000 / factor

    val next: LessonSpeed get() = entries[(ordinal + 1) % entries.size]
}

/** How the last checkpoint was answered. */
enum class AnswerKind {
    MOVE,

    /** With one of [LessonScript.Checkpoint.alsoAccept]. */
    ALSO_STRONG,
    SHOWN,
}

/** What happened in a run, for the server. [seq] counts from 1 in each run. */
sealed interface LessonSignal {
    val seq: Int

    data class Start(override val seq: Int, val isResume: Boolean, val contentVersion: Int) : LessonSignal

    data class Checkpoint(override val seq: Int, val ply: Int, val outcome: CheckpointOutcome) : LessonSignal

    /** The ply to resume at. */
    data class Position(override val seq: Int, val ply: Int) : LessonSignal

    data class Complete(override val seq: Int, val counts: LessonCounts, val durationMillis: Long) : LessonSignal
}

/**
 * One run through a [LessonScript]. It never changes: every function gives the next state, and the same object when the action has
 * no meaning now. Times are milliseconds since the epoch.
 */
data class LessonRun(
    val script: LessonScript,
    val runId: String,
    /** Plies of the game on the board. */
    val ply: Int,
    val phase: LessonPhase,
    /** Moves play by themselves; see [autoplay]. */
    val isPlaying: Boolean = false,
    val speed: LessonSpeed = LessonSpeed.NORMAL,
    /** The story of the game is open. */
    val isStoryOpen: Boolean = false,
    /** The hint of the open checkpoint was used. */
    val isHintShown: Boolean = false,
    /** Open checkpoints whose hint was used: going back and forth does not forget it. Keep it on the device, see [restoreHints]. */
    val hintedPlies: Set<Int> = emptySet(),
    /** Wrong tries at the open checkpoint. */
    val wrongs: Int = 0,
    val wrong: PlayedMove? = null,
    /** Only while the answer shows, in [LessonPhase.ANSWERED]. */
    val answer: AnswerKind? = null,
    /** The first result of each checkpoint counts. */
    val results: Map<Int, CheckpointOutcome> = emptyMap(),
    /** The run reached its end once. */
    val isCompleted: Boolean = false,
    /** All of this run. Send the ones after the last sent: [unsent]. */
    val signals: List<LessonSignal> = emptyList(),
    private val startedAt: Long,
) {
    val counts: LessonCounts get() = LessonCounts.of(results.values)

    val isGuessing: Boolean get() = phase == LessonPhase.GUESS || phase == LessonPhase.WRONG

    private val canGoOn: Boolean get() = phase == LessonPhase.WATCH || phase == LessonPhase.ANSWERED

    /** Milliseconds between two moves; null when nothing plays by itself. */
    val stepMillis: Double? get() = if (isPlaying && canGoOn) speed.stepMillis else null

    val view: LessonView get() = LessonView.of(this)

    fun play(): LessonRun = if (canGoOn && !isPlaying) copy(isPlaying = true) else this

    fun pause(): LessonRun = if (isPlaying) copy(isPlaying = false) else this

    /** The next move by itself. */
    fun tick(now: Long): LessonRun = if (stepMillis != null) advance(now) else this

    /** One ply on, but never past a question. */
    fun next(now: Long): LessonRun = if (canGoOn) copy(isPlaying = false).advance(now) else this

    fun previous(): LessonRun {
        if (ply <= script.startPly) return pause()
        val back = copy(ply = ply - 1, phase = LessonPhase.WATCH, isPlaying = false).withoutTry()
        return back.position()
    }

    /** The player's move at a checkpoint. After an accepted other move the legend's move is on the board, not theirs. */
    fun move(uci: String, now: Long): LessonRun {
        val step = openStep() ?: return this
        val fen = script.fenAt(ply)
        if (Fen.sideToMove(fen) != script.side) return this
        val played = PlayedMove.of(fen, uci) ?: return this
        return when {
            played.uci.equals(step.uci, ignoreCase = true) -> resolve(AnswerKind.MOVE, now)
            step.checkpoint?.alsoAccept.orEmpty().any { it.equals(played.uci, ignoreCase = true) } -> resolve(AnswerKind.ALSO_STRONG, now)
            else -> copy(phase = LessonPhase.WRONG, wrongs = wrongs + 1, wrong = played)
        }
    }

    /** Once for each checkpoint. */
    fun hint(): LessonRun =
        if (isGuessing && !isHintShown) copy(isHintShown = true, hintedPlies = hintedPlies + (ply + 1)) else this

    fun show(now: Long): LessonRun = if (openStep() != null) resolve(AnswerKind.SHOWN, now) else this

    fun toggleStory(): LessonRun = copy(isStoryOpen = !isStoryOpen)

    fun closeStory(): LessonRun = if (isStoryOpen) copy(isStoryOpen = false) else this

    fun withSpeed(speed: LessonSpeed): LessonRun = if (this.speed == speed) this else copy(speed = speed)

    /** "Replay for 3 Stars": a new run at the same speed. */
    fun restart(runId: String, now: Long): LessonRun = start(script, runId, now, speed = speed)

    /** The [hintedPlies] of this lesson that were kept on the device when the player left. */
    fun restoreHints(plies: Collection<Int>): LessonRun {
        val open = plies.filter { it !in results && script.stepAt(it)?.checkpoint != null }
        if (open.isEmpty()) return this
        val hinted = (hintedPlies + open).sorted().toSet()
        return copy(hintedPlies = hinted, isHintShown = isHintShown || (isGuessing && ply + 1 in hinted))
    }

    /** The signals after [lastSent], at most [max]. Only the last position of them is there: the server keeps no other. */
    fun unsent(lastSent: Int, max: Int = MAX_BATCH): List<LessonSignal> {
        val pending = signals.filter { it.seq > lastSent }.take(max)
        val last = pending.indexOfLast { it is LessonSignal.Position }
        return pending.filterIndexed { i, signal -> signal !is LessonSignal.Position || i == last }
    }

    private fun openStep(): LessonScript.Step? = if (isGuessing) script.stepAt(ply + 1)?.takeIf { it.checkpoint != null } else null

    private fun withoutTry() = copy(isHintShown = false, wrongs = 0, wrong = null, answer = null)

    private fun advance(now: Long): LessonRun = when {
        ply >= script.endPly -> done(now)
        isCheckpointAfter(script, ply) ->
            withoutTry().copy(phase = LessonPhase.GUESS, isPlaying = false, isHintShown = ply + 1 in hintedPlies)

        ply + 1 >= script.endPly -> copy(ply = ply + 1).done(now)
        else -> withoutTry().copy(ply = ply + 1, phase = LessonPhase.WATCH).position()
    }

    private fun resolve(kind: AnswerKind, now: Long): LessonRun {
        val solved = ply + 1
        var next = this
        if (solved !in results) {
            val outcome = when {
                kind == AnswerKind.SHOWN -> CheckpointOutcome.SHOWN
                isHintShown -> CheckpointOutcome.HINT
                wrongs > 0 -> CheckpointOutcome.AFTER_WRONG
                else -> CheckpointOutcome.FIRST_TRY
            }
            next = copy(results = results + (solved to outcome)).signal { LessonSignal.Checkpoint(it, solved, outcome) }
        }
        next = next.withoutTry().copy(ply = solved, hintedPlies = hintedPlies - solved, answer = kind)
        return if (solved >= script.endPly) next.done(now) else next.copy(phase = LessonPhase.ANSWERED, isPlaying = true).position()
    }

    private fun done(now: Long): LessonRun {
        val end = withoutTry().copy(ply = script.endPly, phase = LessonPhase.DONE, isPlaying = false)
        if (isCompleted) return end
        return end.copy(isCompleted = true)
            .signal { LessonSignal.Complete(it, counts, (now - startedAt).coerceIn(0, MAX_DURATION_MILLIS)) }
    }

    private fun position(): LessonRun {
        val last = signals.lastOrNull()
        // The last numbers are for the checkpoints and the end.
        val isNews = !(last is LessonSignal.Position && last.ply == ply)
        return if (isNews && signals.size < MAX_SEQ - RESERVED_SEQ) signal { LessonSignal.Position(it, ply) } else this
    }

    private fun signal(make: (seq: Int) -> LessonSignal): LessonRun =
        if (signals.size >= MAX_SEQ) this else copy(signals = signals + make(signals.size + 1))

    companion object {
        /** The server takes no more in one request. */
        const val MAX_BATCH = 20

        private const val MAX_SEQ = 2_000
        private const val RESERVED_SEQ = 50
        private const val MAX_DURATION_MILLIS = 4 * 3_600_000L

        /** A new run. [resume] goes on where another run ended; the server counts it as the same attempt. */
        fun start(
            script: LessonScript,
            runId: String,
            now: Long,
            resume: LessonResume? = null,
            speed: LessonSpeed = LessonSpeed.NORMAL,
        ): LessonRun {
            val ply = resume?.ply?.takeIf { it >= script.startPly && it < script.endPly }?.let(script::resumePly) ?: script.startPly
            return LessonRun(
                script = script,
                runId = runId,
                ply = ply,
                phase = if (isCheckpointAfter(script, ply)) LessonPhase.GUESS else LessonPhase.WATCH,
                speed = speed,
                results = resume?.results.orEmpty().filterKeys { it <= ply },
                startedAt = now,
            ).signal { LessonSignal.Start(it, resume != null, script.contentVersion) }
        }

        private fun isCheckpointAfter(script: LessonScript, ply: Int) =
            ply < script.endPly && script.stepAt(ply + 1)?.checkpoint != null
    }
}
