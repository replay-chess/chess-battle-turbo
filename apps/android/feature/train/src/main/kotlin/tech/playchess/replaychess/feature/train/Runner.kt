package tech.playchess.replaychess.feature.train

import androidx.compose.runtime.Immutable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.chess.rating.GlickoState
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.Exercise
import tech.playchess.replaychess.core.chess.train.ExerciseEvent
import tech.playchess.replaychess.core.chess.train.ExercisePhase
import tech.playchess.replaychess.core.chess.train.ExerciseView
import tech.playchess.replaychess.core.chess.train.QueuedGrade
import tech.playchess.replaychess.core.chess.train.TrainGrade
import tech.playchess.replaychess.core.chess.train.TrainRun
import tech.playchess.replaychess.core.chess.train.TrainStream
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.model.Attempt
import tech.playchess.replaychess.core.data.model.AttemptResults
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.ItemKind
import tech.playchess.replaychess.core.data.model.Report
import tech.playchess.replaychess.core.data.model.ReportReason
import tech.playchess.replaychess.core.data.model.SessionKind
import tech.playchess.replaychess.core.data.model.TrainItem
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import java.util.UUID
import kotlin.math.floor

/** What the runner shows. */
@Immutable
internal data class RunnerState(
    val session: TrainSession,
    val run: TrainRun,
    /** The items of the server by id; a second pass is made from its first one. */
    val sources: Map<String, TrainItem>,
    /** The board jumps to a new item instead of sliding. */
    val jumps: Boolean = true,
    val isGrading: Boolean = false,
    val isEnding: Boolean = false,
    /** Answers in the whole session, also before it was opened again. */
    val graded: Int = 0,
    val hasUnsent: Boolean = false,
) {
    val isPuzzles: Boolean get() = session.kind == SessionKind.Puzzles
    val isPractice: Boolean get() = session.kind == SessionKind.Practice
    val isDone: Boolean get() = run.isDone

    /** Every item has its answer, but more are on their way. */
    val waitsForMore: Boolean get() = !run.isDone && run.current == null

    /** "No more puzzles right now." */
    val ranDry: Boolean get() = run.stream == TrainStream.FAILED

    val item: TrainItem? get() = run.current?.let(::itemOf)
    val phase: ExercisePhase? get() = run.state?.phase.takeIf { run.current != null }
    val view: ExerciseView? = if (run.current != null) run.view else null
    val isGraded: Boolean get() = phase == ExercisePhase.GRADED

    fun itemOf(exercise: Exercise): TrainItem? =
        sources[exercise.id] ?: sources[exercise.copyOf]?.secondPass(exercise.id)

    /** Only as long as it is true: after a miss the item counts as Again. */
    val hintNote: String? get() = view?.hintNote?.takeIf { run.state?.let { it.shown || it.wrongs > 0 } != true }

    /** "Mistake Bank · 2 of 10" */
    val title: String get() = "${session.header.title} · ${run.progress}"

    val status: String
        get() = when {
            isDone -> "Session done"
            waitsForMore -> "Loading more puzzles…"
            else -> view?.status.orEmpty()
        }

    val isStreakReset: Boolean get() = view?.isStreakReset == true && !isDone

    /** "Streak 3", with puzzles also "Rating 1412 +8". */
    val streakLine: String
        get() {
            val rating = run.rating
            if (!isPuzzles || rating == null) return if (isStreakReset) "Streak reset" else "Streak ${run.solveStreak}"
            val change = run.ratingDelta?.takeIf { isGraded && it != 0 }?.let { if (it > 0) " +$it" else " −${-it}" }.orEmpty()
            return "Rating ${floor(rating.rating + 0.5).toInt()}$change · ${if (isStreakReset) "streak reset" else "Streak ${run.solveStreak}"}"
        }

    val doneText: String
        get() {
            val count = if (session.stream) "$graded graded" else "$graded of ${run.items.size} graded"
            return "Session done · $count. Next reviews are scheduled."
        }
}

/** Plays the items of one session one after the other: puzzles, mistakes, positions to review (07 section 7). */
internal class Runner(session: TrainSession, queued: List<QueuedGrade>, private val kit: TrainKit, parent: CoroutineScope) {
    private val scope = parent.child()
    private val mutable: MutableStateFlow<RunnerState>
    val state: StateFlow<RunnerState>

    private val untold = Channel<RunnerNews>(Channel.BUFFERED)
    val news: Flow<RunnerNews> = untold.receiveAsFlow()

    private val now: Long get() = kit.clock.nowMillis()
    private val startedAt = now
    private var timer: Job? = null
    private val themes = HashMap<String, String>()
    private var newestPuzzle: String? = null
    private var shownBroken = 0
    private var shownItem: String? = null

    init {
        val known = session.items.mapNotNull { item -> item.exercise()?.let { item to it } }
        val before = session.items.take(session.resumeIndex).count { it.exercise() != null }
        val run = TrainRun.start(
            items = known.map { it.second },
            now = now,
            resumeIndex = before,
            solveStreak = session.header.solveStreak,
            rating = session.header.rating?.let { GlickoState(it.value, it.rd, it.vol) },
            isPractice = session.kind == SessionKind.Practice,
            isStream = session.stream,
            queued = queued,
        )
        mutable = MutableStateFlow(
            RunnerState(session, run, known.associate { (item, _) -> item.itemId to item }, graded = minOf(run.index, run.items.size)),
        )
        state = mutable.asStateFlow()
        scope.launch { kit.outbox.results.filterIsInstance<OutboxResult.Training>().collect { received(it.results) } }
        scope.launch { kit.outbox.waiting.collect { waiting -> mutable.update { it.copy(hasUnsent = waiting > 0) } } }
        shown()
    }

    // The board

    private fun change(jumps: Boolean = false, change: (TrainRun) -> TrainRun) =
        mutable.update { it.copy(run = change(it.run), jumps = jumps) }

    /** After every new item. */
    private fun shown() {
        reportBroken()
        fetchMore()
        val state = mutable.value
        val item = state.item
        if (item == null) {
            timer?.cancel()
            if (state.isDone) scope.launch { kit.outbox.flush() }
            return
        }
        if (shownItem != item.itemId) {
            shownItem = item.itemId
            kit.analytics.track(
                "train_item_shown",
                mapOf(
                    "kind" to item.kind.key,
                    "theme" to item.theme.key,
                    "rating" to item.rating,
                    "pass" to item.pass,
                    "index" to state.run.index,
                ),
            )
        }
        goOn()
    }

    /** Plays what plays by itself: the opponent's moves and the solution. */
    private fun goOn() {
        timer?.cancel()
        val wait = mutable.value.run.state?.timer ?: return
        timer = scope.launch {
            delay(wait)
            val before = mutable.value.run
            change { it.after(ExerciseEvent.Tick) }
            val after = mutable.value.run
            val prepared = after.prepared ?: return@launch
            val move = if (before.state?.phase == ExercisePhase.SETUP) prepared.setup else prepared.line.getOrNull((after.state?.ply ?: 0) - 1)
            move?.let { kit.sound(it, byOpponent = true) }
            goOn()
        }
    }

    /** Another session takes the place of this one: nothing of it may still move, sound or speak. */
    fun close() = scope.cancel()

    fun play(move: UciMove) {
        if (mutable.value.isEnding) return
        val before = mutable.value.run
        val state = before.state?.takeIf { it.isPlayersTurn && before.current != null } ?: return
        change { it.after(ExerciseEvent.Play(move.uci)) }
        val after = mutable.value.run.state ?: return
        if (after === state) return
        if (after.phase == ExercisePhase.WRONG) {
            kit.wrongMove()
        } else {
            kit.rightMove(after.accepted ?: before.prepared?.line?.getOrNull(state.ply), isLast = after.isGraded)
        }
        goOn()
    }

    fun hint() {
        val hints = mutable.value.run.state?.hints
        change { it.after(ExerciseEvent.Hint) }
        if (mutable.value.run.state?.hints != hints) kit.haptics.perform(HapticCue.Select)
    }

    fun tryAgain() = change { it.after(ExerciseEvent.Retry) }

    fun showSolution() {
        change { it.after(ExerciseEvent.ShowSolution) }
        goOn()
    }

    // Grading

    /** Goes on when the screen is covered or left right after the tap. */
    fun answer(grade: Grade) {
        scope.toTheEnd { grade(grade) }
    }

    /** The answer is on the disk before the next item comes (07 section 8.5). It is sent in the background. */
    suspend fun grade(grade: Grade) {
        val state = mutable.value
        val item = state.item ?: return
        val result = state.run.result(TrainGrade.entries[grade.ordinal], now) ?: return
        if (state.isGrading || state.isEnding) return
        mutable.update { it.copy(isGrading = true) }
        val suggested = Grade.entries[result.flags.suggested.ordinal]
        val attempt = Attempt(
            clientAttemptId = UUID.randomUUID().toString(),
            sessionRef = state.session.ref,
            itemId = item.itemId,
            cardRef = item.cardRef,
            puzzleId = item.puzzleId,
            kind = item.kind,
            solved = result.isSolved,
            firstTry = result.flags.isFirstTry,
            hintsUsed = result.flags.hints,
            wrongMovesUci = result.wrongMoves,
            solutionShown = result.flags.shown,
            timeMs = result.timeMillis,
            grade = grade,
            suggestedGrade = suggested,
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
        themes[attempt.clientAttemptId] = item.theme.label
        if (item.kind == ItemKind.Puzzle) newestPuzzle = attempt.clientAttemptId
        mutable.update { it.copy(run = it.run.graded(result, now), graded = it.graded + 1, isGrading = false, jumps = true) }
        val preview = item.preview?.get(grade)
        preview?.let { untold.trySend(RunnerNews.ComesBack(comesBack(it.label))) }
        countDown(item, state.session)
        kit.analytics.track(
            "train_item_graded",
            mapOf(
                "grade" to grade.key,
                "suggested" to suggested.key,
                "overridden" to (grade != suggested),
                "first_try" to result.flags.isFirstTry,
                "hints" to result.flags.hints,
                "wrongs" to result.flags.wrongs,
                "time_ms" to result.timeMillis,
                "kind" to item.kind.key,
                "pass" to item.pass,
                "interval_days" to preview?.days,
                "offline" to !kit.system.online.value,
            ),
        )
        remember()
        shown()
    }

    /** One due card less, before the server says so. */
    private fun countDown(item: TrainItem, session: TrainSession) {
        if (item.pass != 1 || item.preview == null || !session.countsTowardCap || item.cardRef?.startsWith("m_") != true) return
        kit.session.editBadges { it.copy(bankDue = (it.bankDue - 1).coerceAtLeast(0)) }
    }

    /** The session on the phone knows how far it is, so it can be left and opened again also without a connection. */
    private suspend fun remember() {
        val state = mutable.value
        val items = state.run.items.mapNotNull(state::itemOf)
        kit.api.keep(TrainApi.session(state.session.ref), state.session.copy(items = items, resumeIndex = state.run.index))
    }

    /** Not today. A card stays hidden until tomorrow. */
    fun skip() {
        val state = mutable.value
        val item = state.item ?: return
        change(jumps = true) { it.skipped(now) }
        scope.toTheEnd(::remember)
        item.cardRef?.let { card -> kit.sendAnyway(TrainApi.skip(card, state.session.ref)) { untold.trySend(RunnerNews.NotSkipped) } }
        shown()
    }

    private fun reportBroken() {
        val state = mutable.value
        val broken = state.run.broken.drop(shownBroken)
        if (broken.isEmpty()) return
        shownBroken = state.run.broken.size
        untold.trySend(RunnerNews.SkippedBroken)
        broken.mapNotNull { state.sources[it] }.forEach { item ->
            val card = item.cardRef
            val puzzle = item.puzzleId
            val report = when {
                card != null -> Report.BankPosition(card, ReportReason.IllegalMove, fen = item.fen)
                puzzle != null -> Report.Puzzle(puzzle, ReportReason.IllegalMove, fen = item.fen)
                else -> return@forEach
            }
            // When it fails, the next member who gets the position reports it too.
            kit.sendAnyway(SupportApi.report(report, newIdempotencyKey()))
        }
    }

    // More puzzles

    /** Two items before the end, one request at a time (07 section 7.8). */
    private fun fetchMore() {
        val run = mutable.value.run
        // After a failure each new item is one more chance.
        if (run.stream == TrainStream.FAILED && run.current != null) change(mutable.value.jumps) { it.copy(stream = TrainStream.OPEN) }
        val after = mutable.value.run.extendAfter ?: return
        change(mutable.value.jumps) { it.extending() }
        scope.launch {
            try {
                val more = kit.api.send(TrainApi.extend(mutable.value.session.ref, after)).data
                val waited = mutable.value.waitsForMore
                val new = more.items.mapNotNull { item -> item.exercise()?.let { item to it } }
                mutable.update { state ->
                    state.copy(
                        run = state.run.extended(new.map { it.second }, more.stream, now),
                        sources = state.sources + new.associate { (item, _) -> item.itemId to item },
                        jumps = waited || state.jumps,
                    )
                }
                if (waited) shown()
            } catch (e: ApiException) {
                change(mutable.value.jumps) { it.extendFailed(isOver = e.error.code == ApiErrorCode.CONFLICT) }
                if (mutable.value.isDone) shown()
            }
        }
    }

    // The end

    /** Sends what is left, for 3 seconds at most, and closes the session (07 section 6.7). Null while it is already closing. */
    suspend fun end(reason: EndReason): RunnerExit? {
        val state = mutable.value
        if (state.isEnding) return null
        timer?.cancel()
        mutable.update { it.copy(isEnding = true) }
        val results = state.run.results
        kit.analytics.track(
            if (reason == EndReason.Done) "train_session_completed" else "train_session_abandoned",
            mapOf(
                "kind" to state.session.kind.key,
                "solved" to results.count { it.isSolved },
                "total" to state.run.items.size,
                "perfect" to (state.isDone && results.isNotEmpty() && results.all { it.flags.isFirstTry }),
                "duration_s" to (now - startedAt) / 1000,
            ),
        )
        val exit = try {
            endSession(kit, state.session.ref, reason, state.graded)
        } finally {
            // Also when another screen came on top in the meantime: whoever comes back can go on.
            mutable.update { it.copy(isEnding = false) }
        }
        if (exit == RunnerExit.Offline) goOn()
        return exit
    }

    private fun received(answer: AttemptResults) {
        answer.results.forEach { result ->
            val id = result.clientAttemptId.lowercase()
            val theme = themes.remove(id) ?: return@forEach
            result.theme?.milestone?.let { untold.trySend(RunnerNews.Reached("Milestone · ${theme.lowercase()} $it%")) }
            // Only the newest puzzle knows the whole rating.
            val rating = answer.rating
            if (id == newestPuzzle && rating != null && !mutable.value.isGraded) {
                change(mutable.value.jumps) { it.withServerRating(GlickoState(rating.value, rating.rd, rating.vol)) }
            }
        }
    }
}

/** Ends with [this], or earlier on its own. */
internal fun CoroutineScope.child(): CoroutineScope = CoroutineScope(coroutineContext + SupervisorJob(coroutineContext[Job]))

/** Begins now, and is not cut off when the scope ends. For short work on the phone, not for requests. */
internal fun CoroutineScope.toTheEnd(work: suspend () -> Unit) {
    launch(start = CoroutineStart.UNDISPATCHED) { withContext(NonCancellable) { work() } }
}

/** Both runners close a session in the same way. */
internal suspend fun endSession(kit: TrainKit, ref: String, reason: EndReason, graded: Int): RunnerExit {
    kit.outbox.flush()
    val isOffline = try {
        val summary = kit.api.send(TrainApi.end(ref, reason)).data
        kit.api.keep(TrainApi.summary(ref), summary)
        false
    } catch (e: ApiException) {
        e.error.isConnectionProblem
    }
    return when {
        graded == 0 -> RunnerExit.Leave
        isOffline -> RunnerExit.Offline
        else -> RunnerExit.Summary(graded)
    }
}
