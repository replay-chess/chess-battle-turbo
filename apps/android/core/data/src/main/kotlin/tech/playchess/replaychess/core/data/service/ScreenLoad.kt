package tech.playchess.replaychess.core.data.service

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.route.PaywallReason

/** What a screen has of its GET now. */
@Immutable
data class LoadState<T : Any>(
    val response: ApiResponse<T>? = null,
    /** Why the last load failed; null after one that worked. */
    val error: ApiError? = null,
    /** Failed loads in a row. */
    val failures: Int = 0,
    val isLoading: Boolean = false,
) {
    val value: T? get() = response?.data

    /** The answer on the screen is older than the connection: show the "Offline" chip beside it. */
    val isOffline: Boolean get() = error?.isConnectionProblem == true
}

/**
 * What one screen shows from one GET: the copy on the phone at once, then the answer of the server. A failed refresh keeps
 * what is on the screen (`docs/native/analysis/07` sections 1.5 and 1.6).
 *
 * ```
 * class HomeViewModel(api: ApiClient) : ViewModel() {
 *     val home = ScreenLoad(api, viewModelScope) { MeApi.home() }
 * }
 * …
 * FollowLoad(model.home)     // loads on appearing, on coming back, and when the connection returns
 * ```
 *
 * A null [LoadState.value] with an error: the first load failed, show [LoadFailure].
 *
 * @param scope on the main thread, as `viewModelScope`
 * @param request made again for each load, so it may follow what the person chose
 */
class ScreenLoad<T : Any>(
    private val api: ApiClient,
    private val scope: CoroutineScope,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val request: () -> ApiRequest<T>,
) {
    private val mutable = MutableStateFlow(LoadState<T>())
    val state: StateFlow<LoadState<T>> = mutable.asStateFlow()

    private var loading: Job? = null
    private var waiting: Job? = null
    private var isShown = false
    private var lastChange: Long? = null

    /**
     * Asks the server. While a load runs this waits for it, except with [fresh]: that one may carry an answer from before the
     * change, so it is dropped. Returns when the answer is there.
     */
    suspend fun load(fresh: Boolean = false) = start(fresh).join()

    private fun start(fresh: Boolean): Job {
        loading?.takeIf { it.isActive }?.let { if (fresh) it.cancel() else return it }
        // Not of the caller: a screen that goes away does not cut it off.
        val job = scope.launch(start = CoroutineStart.LAZY) {
            mutable.update { it.copy(isLoading = true) }
            val request = request()
            if (mutable.value.response == null) api.cached(request)?.let { kept -> mutable.update { it.copy(response = kept) } }
            try {
                val answer = api.send(request)
                mutable.value = LoadState(answer)
            } catch (e: ApiException) {
                mutable.update { it.copy(error = e.error, failures = it.failures + 1, isLoading = false) }
            }
        }
        loading = job
        job.start()
        return job
    }

    /** The screen came into view, or the app came back to the front. */
    fun appeared() {
        isShown = true
        start(fresh = false)
    }

    fun disappeared() {
        isShown = false
        waiting?.cancel()
    }

    /** An event says that the server has something new: at most one load in 30 seconds. Out of view nothing, [appeared] loads. */
    fun changed() {
        if (!isShown || waiting?.isActive == true) return
        waiting = scope.launch {
            lastChange?.let { delay((it + EVENT_PAUSE_MILLIS - now()).coerceAtLeast(0)) }
            lastChange = now()
            start(fresh = true)
        }
    }

    /** Changes what is shown at once; the next answer replaces it. */
    fun edit(change: (T) -> T) = mutable.update { state ->
        state.response?.let { state.copy(response = it.copy(data = change(it.data))) } ?: state
    }

    /** Forgets everything, before [request] asks for something else. */
    fun reset() {
        loading?.cancel()
        waiting?.cancel()
        mutable.value = LoadState()
    }

    private companion object {
        const val EVENT_PAUSE_MILLIS = 30_000L
    }
}

/**
 * Loads when the screen appears, when the app comes back, when the connection returns after a failure, and when training
 * answers were counted: the plan, the bank and Home have new numbers then.
 */
@Composable
fun FollowLoad(load: ScreenLoad<*>) {
    val services = LocalAppServices.current
    LifecycleStartEffect(load) {
        load.appeared()
        onStopOrDispose { load.disappeared() }
    }
    LaunchedEffect(load, services) {
        services.outbox.results.filterIsInstance<OutboxResult.Training>().collect { load.changed() }
    }
    LaunchedEffect(load, services) {
        merge(services.system.online.drop(1), services.realtime.status.drop(1).map { it == RealtimeStatus.Live })
            .collect { if (it && load.state.value.error != null) load.load(fresh = true) }
    }
}

/** What a screen says when its first load failed (07 section 1.5). `RcLoadFailure` of the design system draws it. */
@Immutable
data class LoadFailure(
    val title: String,
    val message: String,
    val isOffline: Boolean = false,
    /** The server asked to wait this long. */
    val waitSeconds: Int? = null,
) {
    companion object {
        /** Null while there is something to show, or while the first load runs. [what]: "your home page". */
        fun of(state: LoadState<*>, what: String): LoadFailure? =
            state.error?.takeIf { state.value == null }?.let { of(it, what, state.failures) }

        /** [failures]: how often it failed in a row. */
        fun of(error: ApiError, what: String, failures: Int = 1): LoadFailure {
            if (error.code == ApiErrorCode.OFFLINE || error.code == ApiErrorCode.NETWORK) {
                return LoadFailure("Needs a connection", "This loads when you’re back online.", isOffline = true)
            }
            val title = "Couldn’t load $what"
            if (error.code == ApiErrorCode.RATE_LIMITED && error.retryAfterSeconds != null) {
                return LoadFailure(title, "That was a lot at once. Take a short break.", waitSeconds = error.retryAfterSeconds)
            }
            val again = failures > 1
            val message = when {
                error.code == ApiErrorCode.TIMEOUT && !again -> "It took too long to answer. Trying again usually fixes it."
                error.code == ApiErrorCode.TIMEOUT -> "Still too slow. Try again in a minute."
                !again -> "Trying again usually fixes it."
                error.status >= 500 || error.code == ApiErrorCode.CONTRACT_MISMATCH ->
                    "Still not working. We’ve been notified and are looking at it."
                else -> "Still not working. Try again in a minute."
            }
            val reference = error.requestId?.takeIf { again }?.let { "\nEvent ID ${it.take(8)}" }.orEmpty()
            return LoadFailure(title, message + reference)
        }
    }
}

/** Why a person sees the membership card and not the screen of a member. Only for someone without [Entitlement.member]. */
val Entitlement.paywallReason: PaywallReason
    get() = when {
        state == MembershipState.Paused -> PaywallReason.Paused
        state == MembershipState.None -> if (trial.eligible) PaywallReason.TrialAvailable else PaywallReason.TrialUsed
        paymentIssue?.state == PaymentIssueState.Expired -> PaywallReason.PaymentFailed
        state == MembershipState.Lapsed && trial.used && planKey == null -> PaywallReason.TrialUsed
        else -> PaywallReason.Expired
    }

/** Null: the call failed for another reason than the membership. */
val ApiError.paywallReason: PaywallReason?
    get() = when (code) {
        ApiErrorCode.SUBSCRIPTION_REQUIRED -> PaywallReason.of(reason)
        ApiErrorCode.PAYMENT_UPDATE_REQUIRED -> PaywallReason.PaymentFailed
        else -> null
    }

/**
 * The words of the card in place of a member's screen (ruling R12). No price and no word about the website. `RcMemberGate` of
 * the design system draws it.
 */
@Immutable
data class MemberGate(val title: String, val message: String, val button: String) {
    companion object {
        /**
         * @param offer what the screen gives a member, one sentence
         * @param keep "training", for "Renew to keep training."
         */
        fun of(reason: PaywallReason, offer: String, keep: String): MemberGate {
            val saved = "Your games, reviews and Mistake Bank are saved."
            return when (reason) {
                PaywallReason.Required, PaywallReason.TrialAvailable ->
                    MemberGate("Coaching Needs a Membership", offer, "See Membership")
                PaywallReason.TrialUsed, PaywallReason.Expired ->
                    MemberGate("Your Membership Has Ended", "Renew to keep $keep. $saved", "Renew Membership")
                PaywallReason.PaymentFailed -> MemberGate(
                    "Your Last Payment Didn’t Go Through",
                    "Update your payment method to keep $keep. $saved",
                    "Update Payment Method",
                )
                PaywallReason.Paused ->
                    MemberGate("Your Membership Is Paused", "Resume it to keep $keep. $saved", "Resume Membership")
            }
        }
    }
}
