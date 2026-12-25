package tech.playchess.replaychess.feature.learn.lesson

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.lesson.LessonPhase
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.chess.lesson.LessonSpeed
import tech.playchess.replaychess.core.chess.lesson.autoplay
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.LearnApi
import tech.playchess.replaychess.core.data.model.Lesson
import tech.playchess.replaychess.core.data.model.LessonDetail
import tech.playchess.replaychess.core.data.model.LessonEntryPoint
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.LessonOutbox
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.MoveCues
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.viewer
import java.util.UUID

@Immutable
internal data class LessonState(
    val viewer: Viewer,
    val lesson: Lesson? = null,
    val run: LessonRun? = null,
    /** The lesson did not come. */
    val error: ApiError? = null,
    val isRetrying: Boolean = false,
    /** "Finish Lesson" waits a moment for the server. */
    val isFinishing: Boolean = false,
    /** The last page is open. */
    val finish: LessonFinish? = null,
)

/** LN6 and LN7: a narrated game that stops where the member has to find the legend's move (docs/native/analysis/09 section 5.7). */
@HiltViewModel(assistedFactory = LessonViewModel.Factory::class)
internal class LessonViewModel @AssistedInject constructor(
    @Assisted val slug: String,
    @Assisted private val source: LessonSource?,
    private val api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    sounds: SoundPlayer,
    private val haptics: Haptics,
    private val outbox: Outbox,
    private val clock: ServerClock,
    private val memories: LessonMemories,
    val analytics: Analytics,
) : ViewModel() {
    private val cues = MoveCues(sounds, haptics)
    private val viewer = session.viewer(viewModelScope)
    private val person: Flow<String> = session.state.mapNotNull { (it as? SessionState.SignedIn)?.me?.user?.ref }
    private var personRef: String? = null

    private val shown = MutableStateFlow(LessonState(viewer.value))
    val state: StateFlow<LessonState> = shown.asStateFlow()

    private val updates = Channel<Unit>(Channel.CONFLATED)

    /** The lesson was changed on the server while the member was in it. It starts again. */
    val updated: Flow<Unit> = updates.receiveAsFlow()

    private val writing = Mutex()
    private var loading: Job? = null

    /** Opening a lesson is no start: nothing is sent before the member does something. */
    private var hasActed = false

    /** The last event that is in the outbox, by its number. */
    private var written = 0
    private var bestBefore = 0

    init {
        viewModelScope.launch { viewer.collect { who -> shown.update { it.copy(viewer = who) } } }
        viewModelScope.launch { outbox.results.collect(::hear) }
        viewModelScope.launch { autoplay(shown.mapNotNull { it.run }.distinctUntilChanged(), clock::nowMillis) { now -> change { it.tick(now) } } }
        // The paywall or the network was in the way.
        viewModelScope.launch { viewer.map { it.isMember }.distinctUntilChanged().drop(1).filter { it }.collect { if (isStuck) load() } }
        viewModelScope.launch { status.online.drop(1).filter { it }.collect { if (isStuck) load() } }
        load()
    }

    private val isStuck: Boolean get() = shown.value.run { run == null && error != null }

    // The lesson

    fun load() {
        if (loading?.isActive == true) return
        loading = viewModelScope.launch {
            shown.update { it.copy(isRetrying = it.error != null) }
            val request = LearnApi.lesson(slug)
            try {
                open(api.send(request).data)
            } catch (problem: ApiException) {
                // A lesson that was opened once is on the phone and runs without a connection.
                val kept = if (problem.error.isConnectionProblem || problem.error.status >= 500) api.cached(request)?.data else null
                if (kept != null) open(kept) else shown.update { it.copy(error = problem.error) }
            }
            shown.update { it.copy(isRetrying = false) }
        }
    }

    private suspend fun open(detail: LessonDetail) {
        val lesson = detail.lesson
        val me = withTimeoutOrNull(PATIENCE_MILLIS) { person.first() }
        personRef = me
        val memory = me?.let { memories.read(it, slug) }
        val waits = outbox.entries(OutboxEntry.STREAM_LESSON).any { it.payload["slug"]?.jsonPrimitive?.contentOrNull == slug }
        val script = lesson.script()
        val resume = resumeOf(script, detail.progress, memory, waits)
        val run = LessonRun.start(script, newRun(), clock.nowMillis(), resume, shown.value.run?.speed ?: LessonSpeed.NORMAL)
        bestBefore = detail.progress?.bestStars ?: 0
        begin(lesson, if (memory != null && memory.contentVersion == script.contentVersion) run.restoreHints(memory.hinted) else run)
    }

    private fun begin(lesson: Lesson, run: LessonRun) {
        hasActed = false
        written = 0
        shown.update { it.copy(lesson = lesson, run = run, error = null, finish = null, isFinishing = false) }
        cues.prepare()
    }

    // What the member does

    fun togglePlay() = act { if (it.isPlaying) it.pause() else it.play() }

    fun next() = act { it.next(clock.nowMillis()) }

    fun previous() = act { it.previous() }

    fun hint() {
        haptics.perform(HapticCue.Select)
        act { it.hint() }
    }

    fun showMove() = act { it.show(clock.nowMillis()) }

    fun move(uci: String) = act { it.move(uci, clock.nowMillis()) }

    fun changeSpeed() {
        val speed = shown.value.run?.speed?.next ?: return
        shown.update { it.copy(run = it.run?.withSpeed(speed)) }
        haptics.perform(HapticCue.ValueStep)
        analytics.track("learn_lesson_speed_changed", mapOf("lesson" to slug, "speed" to speed.label))
    }

    fun openStory() {
        analytics.track("learn_lesson_story_toggled", mapOf("lesson" to slug))
        pause()
    }

    /** Also when the app goes to the background. */
    fun pause() = change { it.pause() }

    private fun act(step: (LessonRun) -> LessonRun) {
        hasActed = true
        change(step)
    }

    private fun change(step: (LessonRun) -> LessonRun) {
        val before = shown.value.run ?: return
        val after = step(before)
        if (after == before) return
        shown.update { it.copy(run = after) }
        val solved = after.results.size > before.results.size
        when {
            after.phase == LessonPhase.DONE && before.phase != LessonPhase.DONE -> {
                after.script.stepAt(after.ply)?.takeIf { after.ply > before.ply }?.let { cues.sound(it.san) }
                haptics.perform(HapticCue.Achievement)
            }
            solved -> {
                after.script.stepAt(after.ply)?.let { cues.sound(it.san) }
                haptics.perform(HapticCue.AnswerCorrect)
            }
            after.ply == before.ply + 1 -> after.script.stepAt(after.ply)?.let { cues.moved(it.san) }
            after.wrongs > before.wrongs -> cues.wrong()
        }
        keep(after)
    }

    // Saving

    /** Everything that happened goes into the outbox at once. It sends the events together. */
    private fun keep(run: LessonRun) {
        if (!hasActed) return
        personRef?.let { memories.write(it, slug, LessonMemory.of(run)) }
        val news = run.signals.filter { it.seq > written }
        if (news.isEmpty()) return
        written = news.last().seq
        val from = source?.let { from -> LessonEntryPoint.entries.firstOrNull { it.key == from.key } }
        val at = clock.nowMillis()
        // Undispatched: the order stays, and a screen that closes loses nothing.
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            withContext(NonCancellable) {
                writing.withLock { news.forEach { outbox.add(LessonOutbox.entry(slug, run.runId, it.event(), at, from)) } }
            }
            // The last page shows what the server says about the run.
            if (run.isCompleted) outbox.flush(PATIENCE_MILLIS)
        }
    }

    private var saved: Pair<String, OutboxResult.Lesson>? = null

    /** The last run that the server did not take. */
    private var refused: String? = null

    private fun hear(result: OutboxResult) {
        val run = shown.value.run ?: return
        when (result) {
            is OutboxResult.Lesson -> if (result.runId == run.runId && run.isCompleted && result.saved.stars != null) {
                saved = run.runId to result
                shown.update { state -> state.copy(finish = state.finish?.copy(saved = result.saved)) }
            }
            is OutboxResult.Refused -> {
                if (result.ids.none { it.startsWith(run.runId) }) return
                refused = run.runId
                // A finished lesson stays finished on the screen. It only no longer says that it waits.
                shown.update { state -> state.copy(finish = state.finish?.copy(isRefused = true)) }
                val isGone = result.error.code == ApiErrorCode.CONFLICT || result.error.code == ApiErrorCode.NOT_FOUND
                if (!isGone) return
                personRef?.let { memories.write(it, slug, null) }
                if (run.isCompleted) return
                shown.update { it.copy(run = null, lesson = null) }
                updates.trySend(Unit)
                load()
            }
            else -> Unit
        }
    }

    /** "Finish Lesson": the last page, with the server's answer when it comes soon. */
    fun finish() {
        val run = shown.value.run ?: return
        val lesson = shown.value.lesson ?: return
        if (!run.isCompleted || shown.value.isFinishing) return
        shown.update { it.copy(isFinishing = true) }
        viewModelScope.launch {
            writing.withLock { }
            if (saved?.first != run.runId) outbox.flush(PATIENCE_MILLIS)
            analytics.track("learn_lesson_complete_viewed", mapOf("lesson" to slug))
            val answer = saved?.takeIf { it.first == run.runId }?.second?.saved
            shown.update {
                it.copy(isFinishing = false, finish = LessonFinish(lesson, run.results, bestBefore, answer, isRefused = answer == null && refused == run.runId))
            }
        }
    }

    /** "Replay for 3 Stars" */
    fun replay() {
        val run = shown.value.run ?: return
        val lesson = shown.value.lesson ?: return
        analytics.track("learn_lesson_replay_clicked", mapOf("lesson" to slug))
        bestBefore = maxOf(bestBefore, run.counts.stars, shown.value.finish?.saved?.bestStars ?: 0)
        begin(lesson, run.restart(newRun(), clock.nowMillis()))
    }

    private fun newRun(): String = UUID.randomUUID().toString()

    @AssistedFactory
    interface Factory {
        fun create(slug: String, source: LessonSource?): LessonViewModel
    }

    private companion object {
        const val PATIENCE_MILLIS = 3_000L
    }
}
