package tech.playchess.replaychess.feature.learn.drill

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.train.DrillRun
import tech.playchess.replaychess.core.chess.train.DrillScore
import tech.playchess.replaychess.core.chess.train.OpeningLine
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.DrillResult
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.DrillOutbox
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.openings.OpeningState
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.MoveCues
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.Visitor
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.viewer
import java.util.UUID

/** One opening line played from memory, and what became of the result (docs/native/analysis/09 section 5.10). */
@Immutable
internal data class DrillState(
    val page: Page<OpeningDetail> = Page(),
    val viewer: Viewer,
    val run: DrillRun? = null,
    val save: Save? = null,
) {
    sealed interface Save {
        /** Not a member: nothing is sent. */
        data class NeedsMembership(val visitor: Visitor) : Save

        /** A member for whom lessons are switched off, or a line the server does not take. */
        data object NotKept : Save

        data object Saving : Save

        data class Saved(val due: String) : Save

        /** On the phone, sent later. */
        data object Waiting : Save

        data object Failed : Save
    }

    /** A line of three moves teaches nothing. */
    val isTooShort: Boolean get() = page.value != null && run == null

    val title: String get() = run?.let { "Drill the ${it.line.shortName}" } ?: "Opening Drill"

    val instruction: String
        get() = run?.line?.side?.let {
            "Play ${it.label}’s moves from memory. ${it.opposite.label} replies by itself. A wrong move slides back."
        }.orEmpty()

    /** Why a move was wrong, else what the last move is for. */
    val words: String get() = run?.let { it.notice ?: it.idea }.orEmpty().curly()

    val isStarted: Boolean get() = run != null && (run.ply > 0 || run.mistakes > 0 || run.isShown)

    /** From 0 to 1, in moves of the person. */
    val progress: Float
        get() {
            val line = run?.line ?: return 0f
            val total = line.steps.indices.count(line::isPlayersPly)
            return (0 until run.ply).count(line::isPlayersPly) / total.coerceAtLeast(1).toFloat()
        }

    /** Once the line is complete. */
    val closing: String?
        get() {
            if (run?.isComplete != true) return null
            return "Line complete." + when (val save = save) {
                is Save.NeedsMembership ->
                    if (save.visitor == Visitor.Lapsed) {
                        " Renew your membership to get this line back tomorrow."
                    } else {
                        " Members get this line back tomorrow, before they forget it."
                    }
                is Save.Saved -> " In your review queue" + (if (save.due.isBlank()) "" else " · ${save.due}") + "."
                Save.Waiting -> " Saved on this device. It goes to your review queue when you’re back online."
                Save.Failed -> " We couldn’t save it to your queue."
                Save.Saving, Save.NotKept, null -> ""
            }
        }

    companion object {
        /** "No mistakes · no hints" */
        fun result(score: DrillScore): String = LearnText.line(
            if (score.mistakes == 0) "No mistakes" else LearnText.count(score.mistakes, "wrong move"),
            if (score.shown == 0) "no hints" else "${LearnText.count(score.shown, "move")} shown",
        )

        /** Null when the line is too short. */
        fun lineOf(opening: OpeningDetail): OpeningLine? {
            val steps = runCatching { OpeningLine.replayUcis(opening.plies.uci) }.getOrNull() ?: return null
            return OpeningLine(opening.name, INITIAL_FEN, opening.userColor, steps, opening.ideas, OpeningState.intro(opening))
                .takeIf { it.isDrillable }
        }
    }
}

/** LN11: the drill of an opening line. */
@HiltViewModel(assistedFactory = DrillViewModel.Factory::class)
internal class DrillViewModel @AssistedInject constructor(
    @Assisted val slug: String,
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    sounds: SoundPlayer,
    private val haptics: Haptics,
    private val outbox: Outbox,
    private val clock: ServerClock,
    val analytics: Analytics,
) : ViewModel() {
    private data class Attempt(val id: String = "", val run: DrillRun? = null, val save: DrillState.Save? = null)

    private val cues = MoveCues(sounds, haptics)
    private val viewer = session.viewer(viewModelScope)
    private val loader = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.opening(slug, it) }
    private val attempt = MutableStateFlow(Attempt())
    private var timer: Job? = null

    val state: StateFlow<DrillState> =
        combine(loader.state, viewer, attempt) { page, who, now -> DrillState(page, who, now.run, now.save) }
            .stateIn(viewModelScope, SharingStarted.Eagerly, DrillState(viewer = viewer.value))

    init {
        viewModelScope.launch {
            loader.state.collect { page ->
                val line = page.value?.let(DrillState::lineOf) ?: return@collect
                val run = attempt.value.run
                // The copy on the phone comes first. A newer line takes its place, but never while somebody plays.
                if (run == null) begin(line) else if (line != run.line && !run.isTouched) put(line)
            }
        }
        viewModelScope.launch { outbox.results.collect(::hear) }
        viewModelScope.launch {
            viewer.collect { who ->
                val (_, run, save) = attempt.value
                when {
                    // Back from the paywall: the result of this line is kept after all.
                    who.isMember && save is DrillState.Save.NeedsMembership -> run?.let(::keep)
                    // The membership has ended. A connection alone sends nothing now.
                    !who.isMember && save == DrillState.Save.Waiting -> saved(DrillState.Save.NeedsMembership(who.visitor))
                }
            }
        }
    }

    private val DrillRun.isTouched: Boolean get() = mistakes > 0 || isShown || (0 until ply).any(line::isPlayersPly)

    fun refresh() = loader.refresh()

    fun restart() {
        attempt.value.run?.line?.let(::begin)
    }

    private fun begin(line: OpeningLine) {
        put(line)
        cues.prepare()
        analytics.track("opening_drill_started", mapOf("opening" to slug))
    }

    private fun put(line: OpeningLine) {
        attempt.value = Attempt(UUID.randomUUID().toString(), DrillRun.start(line, clock.nowMillis()))
        waitForTimer()
    }

    fun play(uci: String) = step { it.play(uci, clock.nowMillis()) }

    fun showMove() {
        haptics.perform(HapticCue.Select)
        step { it.showMove() }
    }

    private fun step(change: (DrillRun) -> DrillRun) {
        val before = attempt.value.run ?: return
        val after = change(before)
        if (after == before) return
        attempt.update { it.copy(run = after) }
        when {
            after.ply > before.ply -> cues.moved(after.line.steps[after.ply - 1].san)
            after.mistakes > before.mistakes -> cues.wrong()
        }
        if (after.isComplete && !before.isComplete) finish(after) else waitForTimer()
    }

    /** The reply of the other side, and a wrong move that goes back. */
    private fun waitForTimer() {
        timer?.cancel()
        val wait = attempt.value.run?.timer ?: return
        timer = viewModelScope.launch {
            delay(wait)
            step { it.tick(clock.nowMillis()) }
        }
    }

    private fun finish(run: DrillRun) {
        haptics.perform(HapticCue.Achievement)
        val score = run.score ?: return
        analytics.track(
            "opening_drill_completed",
            mapOf("opening" to slug, "mistakes" to score.mistakes, "hints" to score.shown, "time_ms" to score.timeMillis),
        )
        val who = viewer.value
        if (who.isMember) return keep(run)
        analytics.track("learn_paywall_hit", mapOf("surface" to "drill_save", "visitor" to who.visitor.key))
        saved(DrillState.Save.NeedsMembership(who.visitor))
    }

    /** The result of a member. */
    private fun keep(run: DrillRun) {
        val score = run.score ?: return
        if (viewer.value.showsPractice) send(score) else saved(DrillState.Save.NotKept)
    }

    /** Also "Try Again": the server counts one attempt once, however often it comes. */
    fun save() {
        attempt.value.run?.score?.let(::send)
    }

    private fun send(score: DrillScore) {
        val id = attempt.value.id
        saved(DrillState.Save.Saving)
        val result = DrillResult(
            clientAttemptId = id,
            mistakes = score.mistakes.coerceAtMost(MOST_MISTAKES),
            hintsUsed = score.shown.coerceAtMost(MOST_HINTS),
            timeMs = score.timeMillis.coerceIn(0, LONGEST_MILLIS),
            reviewedAt = isoTime(clock.nowMillis()),
        )
        viewModelScope.launch {
            outbox.add(DrillOutbox.entry(slug, result))
            outbox.flush(PATIENCE_MILLIS)
            // The answer comes through the results. Without one it waits on the phone.
            val waits = outbox.entries(OutboxEntry.STREAM_DRILL).any { it.id == id }
            val unsent = viewer.value.run { if (isMember) DrillState.Save.Waiting else DrillState.Save.NeedsMembership(visitor) }
            attempt.update { if (it.id == id && it.save == DrillState.Save.Saving && waits) it.copy(save = unsent) else it }
        }
    }

    private fun hear(result: OutboxResult) {
        val id = attempt.value.id
        when (result) {
            is OutboxResult.Drill -> if (result.clientAttemptId == id) saved(DrillState.Save.Saved(result.saved.card.dueLabel))
            is OutboxResult.Refused -> if (id in result.ids) {
                saved(if (result.error.code == ApiErrorCode.NOT_FOUND) DrillState.Save.NotKept else DrillState.Save.Failed)
            }
            is OutboxResult.NeedsMembership ->
                if (attempt.value.save == DrillState.Save.Saving) {
                    // The account on the phone may still say "member": the server knows better.
                    saved(DrillState.Save.NeedsMembership(viewer.value.visitor.takeIf { it != Visitor.Member } ?: Visitor.Lapsed))
                }
            else -> Unit
        }
    }

    private fun saved(save: DrillState.Save) = attempt.update { it.copy(save = save) }

    @AssistedFactory
    interface Factory {
        fun create(slug: String): DrillViewModel
    }

    private companion object {
        /** The server's limits. */
        const val MOST_MISTAKES = 50
        const val MOST_HINTS = 20
        const val LONGEST_MILLIS = 3_600_000L

        /** So long the button says "Saving…". */
        const val PATIENCE_MILLIS = 5_000L
    }
}
