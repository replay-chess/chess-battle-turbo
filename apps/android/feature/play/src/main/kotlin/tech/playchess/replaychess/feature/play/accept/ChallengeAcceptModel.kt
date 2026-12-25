package tech.playchess.replaychess.feature.play.accept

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
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.AcceptedChallenge
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.model.ChallengeStatus
import tech.playchess.replaychess.core.data.model.HubRatings
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.feature.play.challenge.ChallengeCopy
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.Ways

/** Why a link leads nowhere. */
internal enum class DeadLink(val message: String) {
    Unknown("It may have been cancelled, or the link is mistyped."),

    /** A link of the first version of the site. */
    Legacy("This link is from an older version of ReplayChess. Ask your friend for a new one."),
    Expired("Challenge links last 24 hours. Ask your friend for a new one."),
}

/**
 * What `/join/{code}` shows: a function of the link and of who looks at it (port of `acceptPageState`,
 * `packages/domain/src/play/challengeState.ts`).
 */
internal sealed interface JoinState {
    data class Unavailable(val why: DeadLink) : JoinState

    /** The person's own link: back to its screen. */
    data object Own : JoinState

    /** Accepted by somebody else. [gameRef]: to watch. */
    data class Started(val gameRef: String?) : JoinState

    /** The person is one of the two players: open the game. */
    data class Mine(val gameRef: String) : JoinState

    data object Guest : JoinState

    data class Paywall(val reason: PaywallReason) : JoinState

    data object Ready : JoinState

    companion object {
        fun of(challenge: Challenge, me: MeData?): JoinState {
            val gameRef = challenge.gameRef
            val isDead = Unavailable(if (challenge.status == ChallengeStatus.Expired) DeadLink.Expired else DeadLink.Unknown)
            if (me != null && me.user.ref == challenge.creator.ref) {
                return when (challenge.status) {
                    ChallengeStatus.Accepted -> gameRef?.let(::Mine) ?: isDead
                    ChallengeStatus.Open, ChallengeStatus.Declined, ChallengeStatus.Unavailable -> Own
                    else -> isDead
                }
            }
            return when (challenge.status) {
                ChallengeStatus.Accepted -> Started(gameRef)
                ChallengeStatus.Open, ChallengeStatus.Declined -> when {
                    me == null -> Guest
                    me.entitlement.entitled -> Ready
                    else -> Paywall(me.entitlement.paywallReason)
                }
                else -> isDead
            }
        }

        /** "ckabc…": links of the first version of the site carried the id of the row. */
        fun isLegacy(code: String): Boolean = LEGACY.matches(code)

        private val LEGACY = Regex("[cC][A-Za-z0-9]{20,31}")
    }
}

internal sealed interface AcceptPhase {
    data object Loading : AcceptPhase

    data class Failed(val error: ApiError) : AcceptPhase

    data class Missing(val why: DeadLink) : AcceptPhase

    data class Loaded(val challenge: Challenge) : AcceptPhase
}

internal enum class Accepting { No, Joining, StillJoining }

/** [gameRef]: the game that has to end first. */
internal data class AcceptProblem(val text: String, val gameRef: String? = null)

internal data class ChallengeAcceptState(
    val phase: AcceptPhase = AcceptPhase.Loading,
    val me: MeData? = null,
    val ratings: HubRatings? = null,
    val accepting: Accepting = Accepting.No,
    val isDeclining: Boolean = false,
    val problem: AcceptProblem? = null,
)

/** PL5: somebody's challenge link (docs/native/analysis/10, section 5.2). It opens without an account. */
@HiltViewModel(assistedFactory = ChallengeAcceptModel.Factory::class)
internal class ChallengeAcceptModel @AssistedInject constructor(
    @Assisted private val code: String,
    private val api: ApiClient,
    private val session: SessionStore,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(code: String): ChallengeAcceptModel
    }

    private val own = MutableStateFlow(
        ChallengeAcceptState(
            phase = if (JoinState.isLegacy(code)) AcceptPhase.Missing(DeadLink.Legacy) else AcceptPhase.Loading,
            me = session.state.value.me,
        ),
    )
    private var loading: Job? = null

    val ways = Ways()
    val state: StateFlow<ChallengeAcceptState> = combine(own, session.state) { state, session -> state.copy(me = session.me) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, own.value)

    init {
        // Again after signing in, and when the membership begins.
        viewModelScope.launch {
            session.state.map { it.me?.user?.ref to it.me?.entitlement?.entitled }.distinctUntilChanged().drop(1).collect { load() }
        }
    }

    /** When the screen appears, and when the app comes back. */
    fun load() {
        if (own.value.phase == AcceptPhase.Missing(DeadLink.Legacy)) return
        loading?.cancel()
        loading = viewModelScope.launch { read() }
    }

    private suspend fun read() {
        if (own.value.ratings == null) {
            api.cached(PlayApi.hub())?.let { stored -> own.update { it.copy(ratings = stored.data.ratings) } }
        }
        try {
            val challenge = api.send(PlayApi.challenge(code)).data
            own.update { it.copy(phase = AcceptPhase.Loaded(challenge)) }
            (JoinState.of(challenge, session.state.value.me) as? JoinState.Mine)?.let { openGame(it.gameRef) }
        } catch (failed: ApiException) {
            own.update {
                when {
                    failed.error.status in GONE -> it.copy(phase = AcceptPhase.Missing(DeadLink.Unknown))
                    it.phase is AcceptPhase.Loaded -> it
                    else -> it.copy(phase = AcceptPhase.Failed(failed.error))
                }
            }
        }
    }

    fun retry() {
        own.update { it.copy(phase = AcceptPhase.Loading) }
        load()
    }

    private fun openGame(ref: String) = ways.go(Go.Replace(AppRoute.Game(ref)))

    // Buttons

    fun accept() {
        val challenge = (own.value.phase as? AcceptPhase.Loaded)?.challenge ?: return
        if (own.value.accepting != Accepting.No || own.value.isDeclining) return
        own.update { it.copy(accepting = Accepting.Joining, problem = null) }
        viewModelScope.launch {
            try {
                val accepted = join()
                if (challenge.rated && !accepted.rated) ways.go(Go.Say(ChallengeCopy.PAIR_CAP))
                openGame(accepted.gameRef)
            } catch (failed: ApiException) {
                refused(failed.error, challenge)
                // After a success the button keeps turning until the game covers it.
                own.update { it.copy(accepting = Accepting.No) }
            }
        }
    }

    /** One more try by itself after a lost connection: the server answers the second one with the same game. */
    private suspend fun join(): AcceptedChallenge = try {
        api.send(PlayApi.acceptChallenge(code)).data
    } catch (failed: ApiException) {
        val error = failed.error
        val mayHaveArrived = error.code == ApiErrorCode.NETWORK || error.code == ApiErrorCode.TIMEOUT || error.status >= 500
        if (!mayHaveArrived) throw failed
        own.update { it.copy(accepting = Accepting.StillJoining) }
        delay(RETRY_AFTER)
        api.send(PlayApi.acceptChallenge(code)).data
    }

    private suspend fun refused(error: ApiError, challenge: Challenge) {
        val problem = when {
            error.reason == "already_in_game" -> {
                val gameRef = error.detail("gameRef")
                if (gameRef == null) {
                    AcceptProblem(ChallengeCopy.creatorBusy(challenge.creator.displayName))
                } else {
                    AcceptProblem(HubCopy.LIVE_GAME_FIRST, gameRef)
                }
            }
            error.status == PAYMENT_REQUIRED || error.status == CONFLICT || error.status in GONE -> {
                // The link or the membership changed: show what is true now.
                if (error.status == PAYMENT_REQUIRED) session.refresh()
                read()
                val now = (own.value.phase as? AcceptPhase.Loaded)?.challenge ?: return
                // The page looks as before: without a word the button would seem dead.
                if (JoinState.of(now, session.state.value.me) != JoinState.Ready) return
                AcceptProblem("Couldn’t accept. Try again.")
            }
            error.isConnectionProblem -> AcceptProblem("Couldn’t accept. Check your connection and try again.")
            else -> AcceptProblem("Couldn’t accept. Try again.")
        }
        own.update { it.copy(problem = problem) }
    }

    fun decline() {
        if (own.value.isDeclining || own.value.accepting != Accepting.No) return
        own.update { it.copy(isDeclining = true, problem = null) }
        viewModelScope.launch {
            try {
                api.send(PlayApi.declineChallenge(code))
                ways.go(Go.Say("Challenge declined."))
                ways.go(Go.Back)
            } catch (failed: ApiException) {
                if (failed.error.status == CONFLICT || failed.error.status in GONE) {
                    read()
                } else {
                    own.update { it.copy(problem = AcceptProblem("Couldn’t decline. Try again.")) }
                }
            } finally {
                own.update { it.copy(isDeclining = false) }
            }
        }
    }

    fun watch(ref: String) = ways.go(Go.Push(AppRoute.Game(ref)))

    fun openShare() = ways.go(Go.Replace(AppRoute.ChallengeShare(code)))

    fun openPaywall(reason: PaywallReason) = ways.go(Go.Paywall(reason))

    fun openHub() = ways.go(Go.Push(AppRoute.Play()))

    /** Both come back to this invitation. */
    fun signIn() = ways.go(Go.Push(AppRoute.SignIn(returnTo = AppRoute.ChallengeInvite(code).webPath)))

    fun signUp() = ways.go(Go.Push(AppRoute.SignUp(returnTo = AppRoute.ChallengeInvite(code).webPath)))

    fun report(challenge: Challenge) {
        val creator = challenge.creator
        ways.go(Go.Present(AppRoute.Report(ReportTarget.Player(creator.ref, creator.displayName, creator.username))))
    }

    private companion object {
        const val RETRY_AFTER = 1_000L
        const val PAYMENT_REQUIRED = 402
        const val CONFLICT = 409
        val GONE = setOf(400, 404, 410)
    }
}
