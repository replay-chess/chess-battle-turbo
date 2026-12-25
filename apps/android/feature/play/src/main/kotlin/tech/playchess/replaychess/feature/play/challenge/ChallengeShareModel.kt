package tech.playchess.replaychess.feature.play.challenge

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.ChallengeStatus
import tech.playchess.replaychess.core.data.model.HubRatings
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.NewChallenge
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.PushSwitch
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.Ways

internal sealed interface SharePhase {
    data object Loading : SharePhase

    data class Failed(val error: ApiError) : SharePhase

    /** The link is not there any more. */
    data object Missing : SharePhase

    data object Waiting : SharePhase

    data class Joined(val gameRef: String) : SharePhase

    data object Expired : SharePhase

    data object Cancelled : SharePhase
}

internal data class ChallengeShareState(
    val url: String,
    /** For whom the link was made. */
    val opponent: String?,
    val me: MeUser?,
    val phase: SharePhase = SharePhase.Loading,
    val challenge: Challenge? = null,
    val ratings: HubRatings? = null,
    val isCancelling: Boolean = false,
    val isCreating: Boolean = false,
    /** The phone has not been asked yet whether it may show notifications. */
    val offersPush: Boolean = false,
    /** Why Cancel or New Link did not work. */
    val problem: String? = null,
)

/** PL4: the sender's screen of a friend challenge (docs/native/analysis/10, section 5.1). It waits until the friend joins. */
@HiltViewModel(assistedFactory = ChallengeShareModel.Factory::class)
internal class ChallengeShareModel @AssistedInject constructor(
    @Assisted private val code: String,
    private val api: ApiClient,
    private val session: SessionStore,
    config: AppConfig,
    private val clock: ServerClock,
    private val sounds: SoundPlayer,
    private val haptics: Haptics,
    private val links: ChallengeLinks,
    private val push: PushSwitch,
    realtime: Realtime,
    here: HandledHere,
    userEvents: UserEvents,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(code: String): ChallengeShareModel
    }

    private val own = MutableStateFlow(
        ChallengeShareState(
            url = links[code]?.created?.url ?: "${config.siteOrigin}/join/$code",
            opponent = links[code]?.opponent,
            me = session.state.value.me?.user,
        ),
    )
    private val keys = IntentKey()
    private var loading: Job? = null
    private var ending: Job? = null

    /** No toast of the shell for what this screen shows itself, and a socket that stays while the friend is awaited. */
    private val held = listOf(here.challenge(code), realtime.hold(RealtimeHold.Lobby))

    val ways = Ways()
    val state: StateFlow<ChallengeShareState> = own.asStateFlow()

    init {
        links[code]?.let { show(it.created.challenge) }
        viewModelScope.launch {
            api.cached(PlayApi.hub())?.let { stored -> own.update { it.copy(ratings = stored.data.ratings) } }
        }
        viewModelScope.launch {
            userEvents.events.collect { event ->
                when (event) {
                    is UserEvent.ChallengeAccepted -> if (event.code == code) joined(event.gameRef)
                    is UserEvent.ChallengeDeclined -> if (event.code == code) ways.go(Go.Say(ChallengeCopy.declined(event.by.displayName)))
                    else -> Unit
                }
            }
        }
        // The friend may have joined while the socket was away.
        viewModelScope.launch { userEvents.resync.collect { load() } }
    }

    /** When the screen appears, and when the app comes back. */
    fun load() {
        loading?.cancel()
        loading = viewModelScope.launch {
            try {
                show(api.send(PlayApi.challenge(code)).data)
            } catch (failed: ApiException) {
                own.update {
                    when {
                        failed.error.isGone -> it.copy(phase = SharePhase.Missing)
                        it.challenge == null -> it.copy(phase = SharePhase.Failed(failed.error))
                        else -> it
                    }
                }
            }
        }
    }

    /** Again whenever the app is in front: the question may have been answered in the meantime. */
    suspend fun checkPush() {
        val offers = push.isAvailable && push.allowance() == PushAllowance.Unasked
        own.update { it.copy(offersPush = offers) }
    }

    fun askForPush() = ways.go(Go.Present(AppRoute.NotificationPrompt(NotificationEntry.Challenge)))

    fun retry() {
        own.update { it.copy(phase = SharePhase.Loading) }
        load()
    }

    private fun show(challenge: Challenge) {
        // Somebody else's link: their screen is the one with "Accept".
        val me = session.state.value.me?.user
        if (me != null && challenge.creator.ref != me.ref) return ways.go(Go.Replace(AppRoute.ChallengeInvite(code)))
        if (own.value.phase is SharePhase.Joined) return
        own.update { it.copy(challenge = challenge, me = me) }
        val gameRef = challenge.gameRef
        val left = (challenge.expiresAt.isoMillis() ?: Long.MAX_VALUE) - clock.nowMillis()
        when (challenge.status) {
            ChallengeStatus.Accepted -> if (gameRef != null) joined(gameRef) else own.update { it.copy(phase = SharePhase.Missing) }
            ChallengeStatus.Expired -> own.update { it.copy(phase = SharePhase.Expired) }
            ChallengeStatus.Cancelled -> own.update { it.copy(phase = SharePhase.Cancelled) }
            ChallengeStatus.Open, ChallengeStatus.Declined, ChallengeStatus.Unavailable, ChallengeStatus.Unknown -> {
                own.update { it.copy(phase = if (left > 0) SharePhase.Waiting else SharePhase.Expired) }
                expireIn(left)
            }
        }
    }

    /** The link ends by itself. */
    private fun expireIn(millis: Long) {
        ending?.cancel()
        if (millis <= 0) return
        ending = viewModelScope.launch {
            delay(millis)
            own.update { if (it.phase == SharePhase.Waiting) it.copy(phase = SharePhase.Expired) else it }
        }
    }

    private fun joined(gameRef: String) {
        if (own.value.phase is SharePhase.Joined) return
        own.update { it.copy(phase = SharePhase.Joined(gameRef)) }
        sounds.play(SoundCue.Notify)
        haptics.perform(HapticCue.OfferReceived)
        viewModelScope.launch {
            delay(JOINED_SHOWN)
            openGame()
        }
    }

    private var hasOpened = false

    fun openGame() {
        val phase = own.value.phase as? SharePhase.Joined ?: return
        if (hasOpened) return
        hasOpened = true
        ways.go(Go.Replace(AppRoute.Game(phase.gameRef)))
    }

    // Buttons

    fun share() {
        own.value.challenge?.let { ways.go(Go.Share(ChallengeCopy.shareText(it), own.value.url)) }
    }

    fun cancel() {
        if (own.value.phase != SharePhase.Waiting || own.value.isCancelling) return
        own.update { it.copy(isCancelling = true, problem = null) }
        viewModelScope.launch {
            try {
                api.send(PlayApi.cancelChallenge(code))
                own.update { it.copy(phase = SharePhase.Cancelled) }
            } catch (failed: ApiException) {
                val gameRef = failed.error.detail("gameRef")
                when {
                    gameRef != null -> joined(gameRef)
                    failed.error.isGone -> own.update { it.copy(phase = SharePhase.Cancelled) }
                    else -> own.update { it.copy(problem = ChallengeCopy.cancelFailed(failed.error)) }
                }
            } finally {
                own.update { it.copy(isCancelling = false) }
            }
        }
    }

    /** The same options again. A position from a shared link is not named by the server: then the hub asks for new ones. */
    fun createAgain() {
        val next = own.value.challenge?.repeated() ?: return openHub()
        if (own.value.isCreating) return
        own.update { it.copy(isCreating = true, problem = null) }
        viewModelScope.launch {
            try {
                val made = keys.use(next) { key -> api.send(PlayApi.createChallenge(next, key)) }.data
                links.remember(made, own.value.opponent)
                ways.go(Go.Replace(AppRoute.ChallengeShare(made.code)))
            } catch (failed: ApiException) {
                val gameRef = failed.error.detail("gameRef")
                val paywall = failed.error.paywallReason
                when {
                    paywall != null -> ways.go(Go.Paywall(paywall))
                    gameRef != null -> ways.go(Go.Push(AppRoute.Game(gameRef)))
                    else -> own.update { it.copy(problem = ChallengeCopy.createFailed(failed.error)) }
                }
                // After a success the button keeps turning until the next screen covers it.
                own.update { it.copy(isCreating = false) }
            }
        }
    }

    fun openHub() = ways.go(Go.Push(AppRoute.Play(PlaySetup(tab = PlayTab.Friend))))

    override fun onCleared() = held.forEach(AutoCloseable::close)

    private val ApiError.isGone: Boolean get() = status == 404 || status == 410 || status == 400

    companion object {
        private const val JOINED_SHOWN = 1_000L

        internal fun Challenge.repeated(): NewChallenge? {
            val slug = position?.slug
            return when {
                startFrom == ChallengeStart.Start ->
                    NewChallenge(ChallengeStart.Start, tc = tc.preset, color = creatorColor, rated = rated)
                startFrom == ChallengeStart.Legend && slug != null ->
                    NewChallenge(ChallengeStart.Legend, positionSlug = slug, tc = tc.preset, color = creatorColor, rated = rated)
                else -> null
            }
        }
    }
}
