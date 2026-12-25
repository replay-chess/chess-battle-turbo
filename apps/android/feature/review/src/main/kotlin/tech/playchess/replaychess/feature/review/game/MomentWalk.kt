package tech.playchess.replaychess.feature.review.game

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import tech.playchess.replaychess.core.chess.review.MomentOutcome
import tech.playchess.replaychess.core.chess.review.MomentRun
import tech.playchess.replaychess.core.chess.review.PlanChoice
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.KeyMoment
import tech.playchess.replaychess.core.data.model.MomentBankAnswer
import tech.playchess.replaychess.core.data.model.MomentPlan
import tech.playchess.replaychess.core.data.model.ProgressEvent
import tech.playchess.replaychess.core.data.model.ProgressEventType
import tech.playchess.replaychess.core.data.model.ProgressUpdate
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.ReviewOutbox
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.feature.review.shared.moment
import tech.playchess.replaychess.feature.review.shared.outcome
import java.util.UUID
import javax.inject.Inject

/** What the walk needs from the app. */
internal class WalkServices @Inject constructor(
    val api: ApiClient,
    val outbox: Outbox,
    val clock: ServerClock,
    val haptics: Haptics,
    val sounds: SoundPlayer,
    /** Outlives the screen: what was done must reach the server. */
    @param:AppScope val lasting: CoroutineScope,
)

/** The walk through the key moments: guess the better move, see the answer, keep the position. */
internal class MomentWalk(
    review: Review,
    private val line: ReviewLine,
    start: Int,
    private val services: WalkServices,
    private val scope: CoroutineScope,
    /** The first answer of a moment. */
    private val onSettled: (ply: Int, outcome: MomentOutcome, attempts: Int) -> Unit = { _, _, _ -> },
) {
    private val ref = review.ref

    /** Those this version can show. */
    val moments: List<KeyMoment> = review.review?.moments.orEmpty().filter { it.moment() != null }

    /** How the moments ended, now or on an earlier visit. */
    private val outcomes = mutableStateMapOf<Int, MomentOutcome>().apply {
        moments.forEach { moment -> moment.result?.outcome?.let { put(moment.ply, it) } }
    }
    private val bank = mutableStateMapOf<Int, Boolean>().apply { moments.forEach { put(it.ply, it.inBank) } }

    var index: Int by mutableStateOf(start.coerceIn(0, moments.lastIndex))
        private set
    var run: MomentRun by mutableStateOf(runOf(index))
        private set
    var isFinishing: Boolean by mutableStateOf(false)
        private set

    /** Shown once by the screen. */
    var toast: RcToast? by mutableStateOf(null)

    private val events = mutableListOf<ProgressEvent>()
    private val sending = Mutex()
    private var flush: Job? = null
    private val changing = mutableSetOf<Int>()
    private val bankWrites = mutableListOf<Job>()

    val moment: KeyMoment get() = moments[index]
    val isLast: Boolean get() = index == moments.lastIndex
    val header: String get() = run.header(index, moments.size)
    val isInBank: Boolean get() = bank[moment.ply] == true

    init {
        record(ProgressEventType.Viewed)
    }

    private fun runOf(index: Int) = MomentRun(line, checkNotNull(moments[index].moment()), outcome = outcomes[moments[index].ply])

    fun isAnswered(index: Int): Boolean = moments.getOrNull(index)?.let { it.ply in outcomes } == true

    fun go(to: Int) {
        if (to !in moments.indices || to == index) return
        index = to
        run = runOf(to)
        record(ProgressEventType.Viewed)
    }

    fun play(uci: String) {
        val next = run.play(uci)
        if (next === run) return
        run = next
        val isRight = !next.phase.isAsking
        record(ProgressEventType.Attempt, uci = uci.lowercase(), correct = isRight)
        services.haptics.perform(if (isRight) HapticCue.AnswerCorrect else HapticCue.AnswerWrong)
        if (isRight) {
            services.sounds.play(next.accepted?.san.orEmpty().cue)
            settle()
        }
    }

    fun pick(plan: PlanChoice) {
        if (!run.phase.isAsking) return
        services.haptics.perform(HapticCue.Select)
        run = run.pick(plan)
        if (run.plan == plan) record(ProgressEventType.PlanPicked, chip = MomentPlan.entries.first { it.key == plan.key })
    }

    fun reveal() {
        if (!run.phase.isAsking) return
        run = run.reveal()
        record(ProgressEventType.Revealed)
        settle()
    }

    /** [skipToEnd]: with reduced motion the line is there at once. */
    fun showLine(skipToEnd: Boolean) {
        if (run.phase.isAsking) return
        run = run.showLine(skipToEnd)
        record(ProgressEventType.ShowLine)
    }

    /** The next move of the engine's line. */
    fun step() {
        val next = run.step()
        if (next === run) return
        run = next
        services.sounds.play(next.line[next.linePlies - 1].san.cue, byOpponent = true)
    }

    private fun settle() {
        val outcome = run.outcome ?: return
        val ply = moment.ply
        if (ply in outcomes) return
        outcomes[ply] = outcome
        onSettled(ply, outcome, run.attempts)
    }

    // The Mistake Bank

    fun keep(isIn: Boolean) {
        if (isIn != isInBank) keep(moment.ply, isIn, isUndo = false)
    }

    private fun keep(ply: Int, isIn: Boolean, isUndo: Boolean) {
        if (!changing.add(ply)) return
        bank[ply] = isIn
        bankWrites += scope.launch {
            try {
                val answer = services.api.send(ReviewApi.keepMoment(ref, ply, isIn)).data
                bank[ply] = answer.inBank
                if (!isUndo) toast = toastOf(answer) { keep(ply, isIn = true, isUndo = true) }
            } catch (e: ApiException) {
                bank[ply] = !isIn
                val isImpossible = e.error.reason == "not_bankable" || e.error.code == ApiErrorCode.CONFLICT
                toast = RcToast(
                    if (isImpossible) "This position can’t be added to your Mistake Bank" else "Couldn’t update your Mistake Bank",
                    RcToastKind.Error,
                )
            } finally {
                changing -= ply
            }
        }
    }

    private fun toastOf(answer: MomentBankAnswer, undo: () -> Unit): RcToast {
        if (!answer.inBank) return RcToast("Removed from Mistake Bank", RcToastKind.Undo, "Undo", undo)
        val due = answer.card?.dueLabel?.takeIf(String::isNotEmpty)?.let { " · next review ${ReviewCopy.dayInSentence(it)}" }.orEmpty()
        return RcToast("Added to Mistake Bank$due", RcToastKind.Success)
    }

    // Telling the server

    private fun record(type: ProgressEventType, uci: String? = null, correct: Boolean? = null, chip: MomentPlan? = null) {
        events += ProgressEvent(type, moments[index].ply, isoTime(services.clock.nowMillis()), uci, correct, chip)
        flush?.cancel()
        flush = scope.launch {
            delay(QUIET_MILLIS)
            save()
        }
    }

    /** The screen goes away, or the app does. */
    fun flushSoon() {
        flush?.cancel()
        services.lasting.launch { save() }
    }

    /** The events wait on the phone until the server has them. */
    private suspend fun save() = sending.withLock {
        while (events.isNotEmpty()) {
            val batch = events.take(MOST_EVENTS)
            events.subList(0, batch.size).clear()
            val update = ProgressUpdate(index.coerceAtMost(MOST_MOMENTS), batch)
            services.outbox.add(ReviewOutbox.progress(ref, UUID.randomUUID().toString(), update, services.clock.nowMillis()))
        }
    }

    /**
     * "Finish Review": the answers first, then the end of the walk, so that the page after it counts them. It never holds the
     * person for long: what cannot be sent now is sent later.
     */
    suspend fun finish() {
        if (isFinishing) return
        isFinishing = true
        flush?.cancel()
        save()
        bankWrites.joinAll()
        services.outbox.add(ReviewOutbox.finish(ref, services.clock.nowMillis()))
        services.outbox.flush(FINISH_MILLIS)
        isFinishing = false
    }

    private companion object {
        const val QUIET_MILLIS = 1_000L
        const val FINISH_MILLIS = 8_000L
        const val MOST_EVENTS = 50
        const val MOST_MOMENTS = 3
    }
}

/** The sound of a move, by its notation. */
internal val String.cue: SoundCue
    get() = when {
        endsWith('+') || endsWith('#') -> SoundCue.Check
        '=' in this -> SoundCue.Promote
        startsWith("O-O") -> SoundCue.Castle
        'x' in this -> SoundCue.Capture
        else -> SoundCue.Move
    }
