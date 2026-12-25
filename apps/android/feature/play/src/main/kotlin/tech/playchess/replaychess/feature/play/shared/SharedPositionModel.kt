package tech.playchess.replaychess.feature.play.shared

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
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.HubRatings
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.SharedPosition
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.support.GameProblem
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.Viewer
import tech.playchess.replaychess.feature.play.support.Ways
import tech.playchess.replaychess.feature.play.support.paywallReason

internal sealed interface SharedPhase {
    data object Loading : SharedPhase

    data class Failed(val error: ApiError) : SharedPhase

    data object Missing : SharedPhase

    data class Loaded(val position: SharedPosition) : SharedPhase
}

internal enum class SharedAction { Challenge, Bot, StopSharing }

internal data class SharedState(
    val url: String,
    val phase: SharedPhase = SharedPhase.Loading,
    val running: SharedAction? = null,
    val problem: GameProblem? = null,
    val ratings: HubRatings? = null,
    val refused: PaywallReason? = null,
    val me: MeData? = null,
) {
    val viewer: Viewer
        get() = when {
            me == null -> Viewer.Guest
            refused != null -> Viewer.Paywall(refused)
            me.entitlement.entitled -> Viewer.Member
            else -> Viewer.Paywall(me.entitlement.paywallReason)
        }

    fun isOwner(position: SharedPosition): Boolean = me != null && position.sharer?.ref == me.user.ref

    /** Other people write the notes and names here: every position of somebody else can be reported (ruling R35). */
    val canReport: Boolean get() = (phase as? SharedPhase.Loaded)?.let { !isOwner(it.position) } ?: false
}

/** PL6: a position somebody shared (docs/native/analysis/10, section 6.1). It opens without an account. */
@HiltViewModel(assistedFactory = SharedPositionModel.Factory::class)
internal class SharedPositionModel @AssistedInject constructor(
    @Assisted private val code: String,
    private val api: ApiClient,
    session: SessionStore,
    config: AppConfig,
    private val clock: ServerClock,
    private val links: ChallengeLinks,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(code: String): SharedPositionModel
    }

    private val own = MutableStateFlow(SharedState(url = "${config.siteOrigin}/s/${code.lowercase()}", me = session.state.value.me))
    private val keys = IntentKey()
    private var loading: Job? = null

    val ways = Ways()
    val state: StateFlow<SharedState> = combine(own, session.state) { state, session -> state.copy(me = session.me) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, own.value)

    init {
        load()
        // Signed in, or a membership began: the buttons change.
        viewModelScope.launch {
            session.state.map { it.me?.user?.ref to it.me?.entitlement?.entitled }.distinctUntilChanged().drop(1).collect { load() }
        }
    }

    fun load() {
        loading?.cancel()
        loading = viewModelScope.launch {
            own.update { it.copy(refused = null) }
            if (own.value.ratings == null) {
                api.cached(PlayApi.hub())?.let { stored -> own.update { it.copy(ratings = stored.data.ratings) } }
            }
            try {
                val position = api.send(PlayApi.sharedPosition(code)).data
                own.update { it.copy(phase = SharedPhase.Loaded(position)) }
            } catch (failed: ApiException) {
                own.update {
                    when {
                        failed.error.isGone -> it.copy(phase = SharedPhase.Missing)
                        it.phase is SharedPhase.Loaded -> it
                        else -> it.copy(phase = SharedPhase.Failed(failed.error))
                    }
                }
            }
        }
    }

    fun retry() {
        own.update { it.copy(phase = SharedPhase.Loading) }
        load()
    }

    fun challengeFriend(position: SharedPosition) = run(SharedAction.Challenge) {
        val challenge = position.toChallenge()
        val made = api.send(PlayApi.createChallenge(challenge, keys.keyFor(challenge))).data
        links.remember(made, opponent = null)
        ways.go(Go.Push(AppRoute.ChallengeShare(made.code)))
    }

    fun playBot(position: SharedPosition) = run(SharedAction.Bot) {
        val game = position.toBotGame()
        val made = api.send(PlayApi.createGame(game, keys.keyFor(game))).data
        ways.go(Go.Push(AppRoute.Game(made.game.ref)))
    }

    private fun run(action: SharedAction, work: suspend () -> Unit) {
        if (own.value.running != null) return
        own.update { it.copy(running = action, problem = null) }
        viewModelScope.launch {
            try {
                work()
                keys.finish()
            } catch (failed: ApiException) {
                failed(failed.error)
            } finally {
                own.update { it.copy(running = null) }
            }
        }
    }

    private fun failed(error: ApiError) {
        val paywall = error.paywallReason
        when {
            paywall != null -> own.update { it.copy(refused = paywall) }
            error.isGone -> load()
            else -> show(GameProblem.of(error, clock.nowMillis(), "Couldn’t create the game."))
        }
    }

    private fun show(problem: GameProblem) {
        own.update { it.copy(problem = problem) }
        if (problem !is GameProblem.Wait) return
        viewModelScope.launch {
            delay(maxOf(1_000, problem.until - clock.nowMillis()))
            own.update { if (it.problem == problem) it.copy(problem = null) else it }
        }
    }

    fun stopSharing() {
        if (own.value.running != null) return
        own.update { it.copy(running = SharedAction.StopSharing, problem = null) }
        viewModelScope.launch {
            try {
                api.send(PlayApi.unsharePosition(code))
                ways.go(Go.Say(SharedPositionCopy.STOPPED, RcToastKind.Success))
                own.update { it.copy(phase = SharedPhase.Missing) }
            } catch (failed: ApiException) {
                own.update {
                    if (failed.error.isGone) {
                        it.copy(phase = SharedPhase.Missing)
                    } else {
                        it.copy(problem = GameProblem.Text(SharedPositionCopy.STOP_FAILED))
                    }
                }
            } finally {
                own.update { it.copy(running = null) }
            }
        }
    }

    fun share() = ways.go(Go.Share("A chess position on ReplayChess", own.value.url))

    fun report() = ways.go(Go.Present(AppRoute.Report(ReportTarget.SharedPosition(code.lowercase()))))

    fun openGame(ref: String) = ways.go(Go.Push(AppRoute.Game(ref)))

    fun openPaywall(reason: PaywallReason) = ways.go(Go.Paywall(reason))

    /** Both come back to this position. */
    fun signIn() = ways.go(Go.Push(AppRoute.SignIn(returnTo = AppRoute.SharedPosition(code).webPath)))

    fun signUp() = ways.go(Go.Push(AppRoute.SignUp(returnTo = AppRoute.SharedPosition(code).webPath)))

    fun openLegendPositions() = ways.go(Go.Push(AppRoute.Learn(LearnSection.Positions())))

    private val ApiError.isGone: Boolean get() = status == 404 || status == 410 || status == 400
}
