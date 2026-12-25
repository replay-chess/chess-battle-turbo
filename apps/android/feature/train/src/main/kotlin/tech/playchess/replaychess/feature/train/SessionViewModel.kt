package tech.playchess.replaychess.feature.train

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.train.QueuedGrade
import tech.playchess.replaychess.core.chess.train.TrainGrade
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.ItemKind
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.SessionKind
import tech.playchess.replaychess.core.data.model.SessionState
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.forNewSession
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import tech.playchess.replaychess.core.data.service.paywallReason
import kotlin.math.abs

internal sealed interface SessionStage {
    /** The person chooses a theme first, so that no session is made for nothing. */
    data object Choosing : SessionStage

    data object Loading : SessionStage

    data class Problem(val problem: SessionProblem) : SessionStage

    data class Failed(val failure: LoadFailure) : SessionStage

    data class Paywall(val reason: PaywallReason) : SessionStage

    data class Empty(val session: TrainSession) : SessionStage

    data class Puzzles(val runner: Runner) : SessionStage

    data class Openings(val runner: OpeningsRunner) : SessionStage

    /** It was over already: show its summary. */
    data class Finished(val ref: String) : SessionStage
}

/** Creates or resumes the session of a link and picks its runner (07 sections 6 and 7). */
@HiltViewModel(assistedFactory = SessionViewModel.Factory::class)
internal class SessionViewModel @AssistedInject constructor(
    @Assisted start: SessionStart,
    private val saved: SavedStateHandle,
    private val kit: TrainKit,
    val starter: SessionStarter,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(start: SessionStart): SessionViewModel
    }

    // When the system ended the app, the link must not make a second session.
    private var link: SessionStart = saved.get<String>(SESSION)?.let { SessionStart.Resume(it) } ?: start

    private val mutable = MutableStateFlow(
        if ((link as? SessionStart.Puzzles)?.pickTheme == true) SessionStage.Choosing else SessionStage.Loading,
    )
    val stage: StateFlow<SessionStage> = mutable.asStateFlow()
    private var failures = 0

    init {
        kit.sounds.prepare()
        if (mutable.value == SessionStage.Loading) open()
    }

    fun retry() {
        if (mutable.value !is SessionStage.Failed) return
        mutable.value = SessionStage.Loading
        open()
    }

    private fun open() {
        viewModelScope.launch {
            try {
                val link = link
                play(if (link is SessionStart.Resume) resume(link.sessionRef) else starter.create(link.newSession()))
                failures = 0
            } catch (e: ApiException) {
                failures++
                val error = e.error
                val reason = error.paywallReason
                val problem = SessionProblem.of(error)
                mutable.value = when {
                    reason != null -> SessionStage.Paywall(reason)
                    problem != null -> SessionStage.Problem(problem)
                    else -> SessionStage.Failed(LoadFailure.of(error, "this session", failures))
                }
            }
        }
    }

    /**
     * The copy of the last minute was made by the button that led here, or by the runner. Else the server knows how far it got;
     * the copy on the phone will do when it is offline, or when it is ahead because answers still wait.
     */
    private suspend fun resume(ref: String): TrainSession {
        val request = TrainApi.session(ref)
        val kept = kit.api.cached(request)
        val age = kept?.savedAt?.let { abs(System.currentTimeMillis() - it) }
        if (kept != null && age != null && age < JUST_NOW_MILLIS) return kept.data
        val answer = try {
            kit.api.send(request).data
        } catch (e: ApiException) {
            if (e.error.isConnectionProblem && kept != null) return kept.data
            throw e
        }
        val isAhead = kept != null && answer.status == SessionState.Active && kept.data.resumeIndex > answer.resumeIndex
        return if (isAhead) kept.data else answer
    }

    private suspend fun play(session: TrainSession) {
        closeRunner()
        val isOver = session.status == SessionState.Completed || session.status == SessionState.Abandoned
        if (session.items.isEmpty()) {
            mutable.value = SessionStage.Empty(session)
            return
        }
        link = SessionStart.Resume(session.ref)
        saved[SESSION] = session.ref
        if (isOver) {
            mutable.value = SessionStage.Finished(session.ref)
            return
        }
        // What the server does not know yet.
        val queued = kit.outbox.entries(OutboxEntry.STREAM_TRAINING).map(TrainingOutbox::attemptOf).filter { it.sessionRef == session.ref }.mapNotNull {
            val item = it.itemId ?: return@mapNotNull null
            QueuedGrade(item, TrainGrade.entries[(it.grade ?: it.suggestedGrade).ordinal], it.reviewedAt.isoMillis() ?: 0)
        }
        val isOpenings = session.kind == SessionKind.Openings || session.items.all { it.kind == ItemKind.OpeningLine }
        mutable.value = if (isOpenings) {
            SessionStage.Openings(OpeningsRunner(session, queued, kit, viewModelScope))
        } else {
            SessionStage.Puzzles(Runner(session, queued, kit, viewModelScope))
        }
    }

    private fun closeRunner() = when (val old = mutable.value) {
        is SessionStage.Puzzles -> old.runner.close()
        is SessionStage.Openings -> old.runner.close()
        else -> Unit
    }

    /** Another session in place of this one: a theme, "Start Again". False: this one stays, and [say] got the reason. */
    suspend fun change(to: NewSession, words: String, say: (String) -> Unit): Boolean {
        if (starter.state.value.isBusy) return false
        return try {
            play(starter.create(to))
            true
        } catch (e: ApiException) {
            // The membership ended in the meantime: the card says so, and what was answered is safe.
            e.error.paywallReason?.let {
                closeRunner()
                mutable.value = SessionStage.Paywall(it)
                return true
            }
            say(if (e.error.isConnectionProblem) "Needs a connection" else SessionProblem.of(e.error)?.message ?: words)
            false
        }
    }

    /** Until the session is there. */
    val title: String
        get() = when (link) {
            is SessionStart.Daily -> "Today’s Plan"
            is SessionStart.Puzzles -> "Puzzles"
            is SessionStart.Weakness -> "Weakness Drill"
            is SessionStart.Openings -> "Opening Lines"
            is SessionStart.Again -> "Practice"
            is SessionStart.Resume -> "Training"
            is SessionStart.Bank, is SessionStart.Cards, is SessionStart.Game -> "Mistake Bank"
        }

    private companion object {
        const val SESSION = "session"
        const val JUST_NOW_MILLIS = 60_000L
    }
}

/** The body for `POST /api/train/sessions` (07 section 6.1). */
internal fun SessionStart.newSession(): NewSession = when (this) {
    is SessionStart.Daily -> NewSession.Daily(source)
    is SessionStart.Bank -> NewSession.Bank(source, filter = filter.forNewSession(), practice = practice)
    is SessionStart.Cards -> NewSession.Bank(source, cardRefs = cardRefs.take(MAX_CARDS))
    is SessionStart.Game -> NewSession.Bank(source, gameRef = gameRef)
    is SessionStart.Puzzles -> NewSession.Puzzles(source, theme, count)
    is SessionStart.Weakness -> NewSession.Weakness(SessionSource.Weakness, pattern, size, mix)
    is SessionStart.Openings -> NewSession.Openings(source)
    is SessionStart.Again -> NewSession.Practice(fromSessionRef)
    is SessionStart.Resume -> error("a session that exists is not created")
}

private const val MAX_CARDS = 20
