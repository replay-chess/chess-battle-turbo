package tech.playchess.replaychess.feature.train

import androidx.compose.runtime.Immutable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.DrillRun
import tech.playchess.replaychess.core.chess.train.OpeningLine
import tech.playchess.replaychess.core.chess.train.QueuedGrade
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.Attempt
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.OpeningDrill
import tech.playchess.replaychess.core.data.model.TrainItem
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import java.util.UUID

/** The line of an item, or null when it cannot be played. */
internal fun OpeningDrill.line(): OpeningLine? {
    val steps = try {
        OpeningLine.replayUcis(plies.uci, startFen)
    } catch (_: OpeningLine.LineException) {
        return null
    }
    if (steps.isEmpty()) return null
    return OpeningLine(name, startFen, userColor, steps, ideas, intro)
}

@Immutable
internal data class OpeningsState(
    val session: TrainSession,
    val index: Int,
    /** Null at the end. */
    val run: DrillRun?,
    val jumps: Boolean = true,
    val isGrading: Boolean = false,
    val isEnding: Boolean = false,
    val graded: Int = 0,
    val hasUnsent: Boolean = false,
) {
    val isDone: Boolean get() = run == null
    val item: TrainItem? get() = session.items.getOrNull(index)
    val title: String get() = "Opening Lines · ${minOf(index + 1, session.items.size)} of ${session.items.size}"
    val status: String
        get() = when {
            run == null -> "Session done"
            run.isComplete -> "Line complete."
            run.wrong != null -> "Not the line."
            run.isPlayersTurn -> "Your move"
            else -> "${run.line.side.opposite.label} replies…"
        }
}

/** The member's opening lines that are due (07 section 7.10): play the moves from memory, then grade the line. */
internal class OpeningsRunner(session: TrainSession, queued: List<QueuedGrade>, private val kit: TrainKit, parent: CoroutineScope) {
    private val scope = parent.child()
    private val mutable: MutableStateFlow<OpeningsState>
    val state: StateFlow<OpeningsState>
    private val untold = Channel<RunnerNews>(Channel.BUFFERED)
    val news: Flow<RunnerNews> = untold.receiveAsFlow()
    private val now: Long get() = kit.clock.nowMillis()
    private var timer: Job? = null

    init {
        val reached = queued.maxOfOrNull { grade -> session.items.indexOfFirst { it.itemId == grade.exerciseId } + 1 } ?: 0
        val start = maxOf(session.resumeIndex, reached).coerceAtMost(session.items.size)
        mutable = MutableStateFlow(OpeningsState(session, start, run = null, graded = start))
        state = mutable.asStateFlow()
        scope.launch { kit.outbox.waiting.collect { waiting -> mutable.update { it.copy(hasUnsent = waiting > 0) } } }
        show(start)
    }

    /** The first line from [from] on that can be played. */
    private fun show(from: Int) {
        timer?.cancel()
        val items = mutable.value.session.items
        for (index in from until items.size) {
            val line = items[index].opening?.line()
            if (line != null) {
                mutable.update { it.copy(index = index, run = DrillRun.start(line, now), jumps = true) }
                return goOn()
            }
            untold.trySend(RunnerNews.SkippedBroken)
        }
        mutable.update { it.copy(index = items.size, run = null) }
        scope.launch { kit.outbox.flush() }
    }

    private fun goOn() {
        timer?.cancel()
        val wait = mutable.value.run?.timer ?: return
        timer = scope.launch {
            delay(wait)
            val before = mutable.value.run ?: return@launch
            val after = before.tick(now)
            mutable.update { it.copy(run = after, jumps = false) }
            if (after.ply > before.ply) PlayedMove.of(before.fen, before.line.steps[before.ply].uci)?.let { kit.sound(it, byOpponent = true) }
            goOn()
        }
    }

    fun close() = scope.cancel()

    fun play(move: UciMove) {
        if (mutable.value.isEnding) return
        val before = mutable.value.run?.takeIf { it.isPlayersTurn } ?: return
        val after = before.play(move.uci, now)
        if (after === before) return
        mutable.update { it.copy(run = after, jumps = false) }
        if (after.wrong != null) kit.wrongMove() else kit.rightMove(PlayedMove.of(before.fen, move.uci), isLast = after.isComplete)
        goOn()
    }

    fun showMove() {
        val before = mutable.value.run ?: return
        val after = before.showMove()
        if (after === before || before.isShown) return
        mutable.update { it.copy(run = after) }
        kit.haptics.perform(HapticCue.Select)
    }

    /** Goes on when the screen is covered or left right after the tap. */
    fun answer(grade: Grade) {
        scope.toTheEnd { grade(grade) }
    }

    suspend fun grade(grade: Grade) {
        val state = mutable.value
        val item = state.item ?: return
        val score = state.run?.score ?: return
        if (state.isGrading || state.isEnding) return
        mutable.update { it.copy(isGrading = true) }
        val attempt = Attempt(
            clientAttemptId = UUID.randomUUID().toString(),
            sessionRef = state.session.ref,
            itemId = item.itemId,
            cardRef = item.cardRef,
            puzzleId = null,
            kind = item.kind,
            solved = score.shown == 0,
            firstTry = score.mistakes + score.shown == 0,
            hintsUsed = minOf(score.shown, 2),
            wrongMovesUci = emptyList(),
            solutionShown = score.shown > 0,
            timeMs = score.timeMillis.coerceAtMost(3_600_000),
            grade = grade,
            suggestedGrade = Grade.entries[score.suggested.ordinal],
            cardReps = item.cardReps,
            reviewedAt = isoTime(now),
        )
        try {
            kit.outbox.add(TrainingOutbox.entry(attempt))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            mutable.update { it.copy(isGrading = false) }
            untold.trySend(RunnerNews.NotSaved)
            return
        }
        kit.haptics.perform(HapticCue.Select)
        item.preview?.get(grade)?.let { untold.trySend(RunnerNews.ComesBack(comesBack(it.label))) }
        mutable.update { it.copy(graded = it.graded + 1, isGrading = false) }
        show(state.index + 1)
        kit.api.keep(TrainApi.session(state.session.ref), state.session.copy(resumeIndex = state.index + 1))
    }

    suspend fun end(reason: EndReason): RunnerExit? {
        val state = mutable.value
        if (state.isEnding) return null
        timer?.cancel()
        mutable.update { it.copy(isEnding = true) }
        val exit = try {
            endSession(kit, state.session.ref, reason, state.graded)
        } finally {
            mutable.update { it.copy(isEnding = false) }
        }
        if (exit == RunnerExit.Offline) goOn()
        return exit
    }
}
