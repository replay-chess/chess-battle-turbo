package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rating.GlickoState
import tech.playchess.replaychess.core.chess.rating.PuzzleRatingPreview

/** Whether more items can come. */
enum class TrainStream {
    /** The session has a fixed number of items, or the server has no more. */
    CLOSED,
    OPEN,

    /** The next items are on their way. */
    LOADING,

    /** "No more puzzles right now." */
    FAILED,
}

/** An exercise that is over, as the attempt for the server wants it. */
data class ExerciseResult(
    val exercise: Exercise,
    val flags: SolveFlags,
    val wrongMoves: List<String>,
    val grade: TrainGrade,
    val timeMillis: Long,
) {
    val isSolved: Boolean get() = !flags.shown
}

/** A grade that waits in the outbox. */
data class QueuedGrade(val exerciseId: String, val grade: TrainGrade, val reviewedAt: Long)

/**
 * A training session on the screen: the queue, the exercise on the board, the streak and the rating. It never changes: every
 * function gives the next state. It knows no network and no timers; the caller sends [ExerciseEvent.Tick] after
 * [ExerciseRun.timer] and asks for more items when [extendAfter] is set. All times are in milliseconds.
 */
data class TrainRun(
    val items: List<Exercise>,
    /** Equal to the number of [items] at the end. */
    val index: Int,
    /** The exercise at [index], or the last one when the session is over: the board keeps showing it. */
    val prepared: PreparedExercise?,
    val state: ExerciseRun?,
    val solveStreak: Int,
    /** Null when the session has no rating. */
    val rating: GlickoState?,
    /** The change that the exercise on the board just made. */
    val ratingDelta: Int? = null,
    /** Practice changes no rating. */
    val isPractice: Boolean = false,
    val stream: TrainStream = TrainStream.CLOSED,
    /** The player ended the session. */
    val isEnded: Boolean = false,
    val results: List<ExerciseResult> = emptyList(),
    val skipped: List<String> = emptyList(),
    /** Items whose moves are not legal. They were passed over: tell the player once and report them. */
    val broken: List<String> = emptyList(),
    private val shownAt: Long,
) {
    val isDone: Boolean get() = isEnded || (index >= items.size && stream != TrainStream.LOADING)

    /** The exercise waiting for the player; null at the end. */
    val current: Exercise? get() = if (isEnded) null else items.getOrNull(index)

    /** The exercise after this one. Prepare its board ahead, so that a grade shows it at once. */
    val upcoming: Exercise? get() = items.getOrNull(index + 1)

    /** Null when there was nothing to play at all. */
    val view: ExerciseView?
        get() {
            if (prepared == null || state == null) return null
            val view = ExerciseView.of(prepared, state)
            return if (isDone) view.copy(mover = null, canHint = false, canShowSolution = false) else view
        }

    /** "2 of 3", second passes included. */
    val progress: String
        get() = "${minOf(if (isDone) items.size else index + 1, items.size.coerceAtLeast(1))} of ${items.size}"

    /**
     * Set when it is time to ask the server for more items: the id to send. It is never the id of a second pass, whose place
     * the server does not know.
     */
    val extendAfter: String?
        get() = when {
            stream != TrainStream.OPEN || isEnded || items.size - index - 1 > EXTEND_WHEN_LEFT -> null
            else -> items.lastOrNull { !it.isSecondPass }?.id
        }

    fun after(event: ExerciseEvent): TrainRun {
        val exercise = current ?: return this
        val prepared = prepared ?: return this
        val old = state ?: return this
        val new = old.after(event, prepared)
        if (new === old) return this
        // The second pass moves neither the streak nor the rating: the server counts the first one only.
        if (exercise.isSecondPass) return copy(state = new)
        val flags = new.flags(exercise.kind)
        var next = copy(state = new)
        if (flags.isStreakReset) next = next.copy(solveStreak = 0)
        if (new.isGraded && !old.isGraded) {
            next = next.copy(solveStreak = flags.streakAfter(solveStreak))
            if (exercise.kind == ExerciseKind.PUZZLE && !isPractice && rating != null && exercise.rating != null) {
                val preview = PuzzleRatingPreview.of(rating, exercise.rating, flags.score)
                next = next.copy(rating = preview.next, ratingDelta = preview.delta)
            }
        }
        return next
    }

    /** What to store before [graded]. Null until the exercise is over. */
    fun result(grade: TrainGrade, now: Long): ExerciseResult? {
        val exercise = current ?: return null
        val state = state?.takeIf { it.isGraded } ?: return null
        val time = (now - shownAt).coerceIn(0, MAX_TIME_MILLIS)
        return ExerciseResult(exercise, state.flags(exercise.kind), state.wrongMoves, grade, time)
    }

    /** The next exercise. After Again this one comes back later. */
    fun graded(result: ExerciseResult, now: Long): TrainRun {
        if (result.exercise.id != current?.id) return this
        val comesBack = result.grade == TrainGrade.AGAIN && result.exercise.isScheduled
        return copy(
            items = if (comesBack) Requeue.afterAgain(items, index) else items,
            results = results + result,
        ).enter(index + 1, now)
    }

    /** "Skip for Today" and "Report a Problem". */
    fun skipped(now: Long): TrainRun {
        val exercise = current ?: return this
        return copy(skipped = skipped + exercise.id).enter(index + 1, now)
    }

    fun extending(): TrainRun = if (stream == TrainStream.OPEN) copy(stream = TrainStream.LOADING) else this

    /**
     * The answer to [extending]. An answer without a new item closes the stream: the same question would only bring the same
     * answer again.
     */
    fun extended(more: List<Exercise>, hasMore: Boolean, now: Long): TrainRun {
        val known = items.mapTo(HashSet()) { it.id }
        val fresh = more.filter { known.add(it.id) }
        val open = if (hasMore && fresh.isNotEmpty()) TrainStream.OPEN else TrainStream.CLOSED
        val next = copy(items = items + fresh, stream = open)
        return if (index >= items.size && fresh.isNotEmpty() && !isEnded) next.enter(index, now) else next
    }

    /** [isOver]: the server has ended the session, which is no failure. */
    fun extendFailed(isOver: Boolean): TrainRun = copy(stream = if (isOver) TrainStream.CLOSED else TrainStream.FAILED)

    /** The server's numbers for the newest puzzle of this screen. An older answer would turn the rating back. */
    fun withServerRating(rating: GlickoState): TrainRun = if (this.rating == null) this else copy(rating = rating)

    fun ended(): TrainRun = copy(isEnded = true)

    /** Goes to the first exercise from [from] on that is not broken. */
    private fun enter(from: Int, now: Long): TrainRun {
        val unusable = ArrayList<String>()
        for (i in from until items.size) {
            val prepared = PreparedExercise.of(items[i])
            if (prepared != null) {
                return copy(
                    index = i,
                    prepared = prepared,
                    state = ExerciseRun.start(prepared),
                    ratingDelta = null,
                    broken = broken + unusable,
                    shownAt = now,
                )
            }
            unusable += items[i].id
        }
        return copy(index = items.size, ratingDelta = null, broken = broken + unusable, shownAt = now)
    }

    companion object {
        /** Ask for more when this many exercises, or fewer, wait after the current one. */
        const val EXTEND_WHEN_LEFT = 2

        private const val MAX_TIME_MILLIS = 3_600_000L

        /**
         * [queued] are the grades of this session that the server does not know yet: the session goes on after them, and what
         * was graded Again is in the queue again.
         */
        fun start(
            items: List<Exercise>,
            now: Long,
            resumeIndex: Int = 0,
            solveStreak: Int = 0,
            rating: GlickoState? = null,
            isPractice: Boolean = false,
            isStream: Boolean = false,
            queued: List<QueuedGrade> = emptyList(),
        ): TrainRun {
            val inOrder = queued.sortedBy { it.reviewedAt }
            val queue = withRequeues(items, inOrder.filter { it.grade == TrainGrade.AGAIN }.map { it.exerciseId })
            val reached = inOrder.maxOfOrNull { grade -> queue.indexOfFirst { it.id == grade.exerciseId } + 1 } ?: 0
            return TrainRun(
                items = queue,
                index = 0,
                prepared = null,
                state = null,
                solveStreak = solveStreak,
                rating = rating,
                isPractice = isPractice,
                stream = if (isStream) TrainStream.OPEN else TrainStream.CLOSED,
                shownAt = now,
            ).enter(maxOf(resumeIndex, reached, 0).coerceAtMost(queue.size), now)
        }

        private fun withRequeues(items: List<Exercise>, again: List<String>): List<Exercise> = again.fold(items) { queue, id ->
            Requeue.afterAgain(queue, queue.indexOfFirst { it.id == id })
        }
    }
}
