package tech.playchess.replaychess.core.chess.lesson

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlin.math.ceil

/**
 * When the moves of a lesson are due. Move k comes k steps after the start, so a late timer makes the next wait shorter and the
 * lesson keeps its pace. After more than one whole step (the app was in the background) the count starts again, so that the moves
 * do not race.
 */
class AutoplayClock {
    private var key: Pair<String, LessonSpeed>? = null
    private var anchor = 0L
    private var played = 0

    /** Null when nothing plays by itself. Call it after every change of [run]. */
    fun dueAt(run: LessonRun, now: Long): Long? {
        val step = run.stepMillis
        if (step == null) {
            key = null
            return null
        }
        if (key != run.runId to run.speed) {
            key = run.runId to run.speed
            startAt(now)
        }
        return anchor + ceil((played + 1) * step).toLong()
    }

    /** The move that was due at [due] comes now. */
    fun played(run: LessonRun, due: Long, now: Long) {
        if (now - due > (run.stepMillis ?: return)) startAt(now) else played++
    }

    private fun startAt(now: Long) {
        anchor = now
        played = 0
    }
}

/**
 * Calls [tick] whenever the next move of the lesson is due. It suspends until the collection of [runs] ends. [tick] must put the
 * result of [LessonRun.tick] into [runs].
 */
suspend fun autoplay(runs: Flow<LessonRun>, now: () -> Long, tick: (now: Long) -> Unit) {
    val clock = AutoplayClock()
    runs.collectLatest { run ->
        val due = clock.dueAt(run, now()) ?: return@collectLatest
        delay(due - now())
        now().let {
            clock.played(run, due, it)
            tick(it)
        }
    }
}
