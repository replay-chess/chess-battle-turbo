package tech.playchess.replaychess.feature.review.practice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.Lazy
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.practice.PracticeGame
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CoachApi
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.HintQuestion
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.PracticeContext
import tech.playchess.replaychess.core.data.model.PracticeSource
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PracticeStart
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PersonFiles
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.feature.review.game.cue
import tech.playchess.replaychess.feature.review.shared.has
import tech.playchess.replaychess.feature.review.shared.isMember

/** RV11: play on from a position against the engine of this phone. Untimed, with as many take-backs as one likes. */
@HiltViewModel(assistedFactory = PracticeModel.Factory::class)
internal class PracticeModel @AssistedInject constructor(
    @Assisted val route: AppRoute.Practice,
    private val api: ApiClient,
    private val session: SessionStore,
    private val prefs: PreferencesStore,
    private val engine: Lazy<EngineHost>,
    private val files: PersonFiles,
    private val sounds: SoundPlayer,
    private val haptics: Haptics,
    /** The game is saved although the person leaves at that moment. */
    @param:AppScope private val lasting: CoroutineScope,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data class Ready(val context: PracticeContext, val session: PracticeSession) : Phase

        data object Missing : Phase

        data object Illegal : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    private var isFlipped: Boolean by mutableStateOf(false)

    val user: MeUser? get() = session.state.value.me?.user

    /** The game the position is from. */
    val gameRef: String? get() = (route.start as? PracticeStart.Game)?.gameRef

    /** Nothing goes to the coach before the person allowed it. */
    val hasCoach: Boolean
        get() = session.state.value.let { it.has("coach") && it.isMember } && prefs.preferences.value.ai.allowed

    fun orientation(session: PracticeSession): Side = session.game.human.let { if (isFlipped) it.opposite else it }

    fun flip() {
        isFlipped = !isFlipped
    }

    init {
        load()
    }

    fun load() {
        phase = Phase.Loading
        viewModelScope.launch {
            val request = when (val start = route.start) {
                is PracticeStart.Game -> PlayApi.practiceFromGame(start.gameRef, start.ply)
                is PracticeStart.Position -> PlayApi.practiceFromPosition(start.positionRef)
                is PracticeStart.Fen -> PlayApi.practiceFromFen(start.fen)
            }.copy(keep = true)
            try {
                begin(api.send(request).data)
            } catch (e: ApiException) {
                // The engine needs no internet: a position that was open before opens again.
                val kept = if (e.error.isConnectionProblem) api.cached(request)?.data else null
                if (kept != null) begin(kept) else phase = failed(e.error)
            }
        }
    }

    private fun failed(error: ApiError): Phase {
        error.paywallReason?.let { return Phase.Locked(it) }
        return when (error.code) {
            ApiErrorCode.NOT_FOUND, ApiErrorCode.FORBIDDEN, ApiErrorCode.CONFLICT -> Phase.Missing
            ApiErrorCode.ILLEGAL_POSITION, ApiErrorCode.VALIDATION_FAILED -> Phase.Illegal
            else -> Phase.Failed(error)
        }
    }

    private suspend fun begin(context: PracticeContext) {
        val fresh = PracticeGame.start(context.fen, context.humanColor)
        if (fresh == null) {
            phase = Phase.Illegal
            return
        }
        val saved = files.read(file(context.fen))?.let { PracticeGame.restore(it, context.fen, context.humanColor) }
        val source = context.source.takeIf { it != PracticeSource.Unknown } ?: PracticeSource.Position
        val session = PracticeSession(
            saved ?: fresh,
            source.key,
            context.botElo,
            engine.get(),
            viewModelScope,
            coachWords = if (hasCoach) ({ question -> words(question) }) else null,
            onChange = ::changed,
        )
        phase = Phase.Ready(context, session)
    }

    private suspend fun words(question: HintQuestion): String? = try {
        api.send(CoachApi.hint(question)).data.text
    } catch (_: ApiException) {
        null
    }

    private fun changed(game: PracticeGame, move: Move?) {
        if (move != null) {
            sounds.play(move.san.cue, byOpponent = move.side != game.human)
            haptics.perform(if (move.isCheck) HapticCue.Check else if (move.isCapture) HapticCue.Capture else HapticCue.MoveLanded)
        }
        lasting.launch { files.write(file(game.line.startFen), game.save()) }
    }

    override fun onCleared() {
        (phase as? Phase.Ready)?.session?.stop()
    }

    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Practice): PracticeModel
    }

    internal companion object {
        /** One saved game for a position. */
        fun file(fen: String): String = "practice-" + fen.map { if (it.isLetterOrDigit()) it else '-' }.joinToString("")
    }
}
