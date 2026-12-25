package tech.playchess.replaychess.feature.membership.manage

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.BillingApi
import tech.playchess.replaychess.core.data.model.CancelFeedback
import tech.playchess.replaychess.core.data.model.CancelRequest
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Membership
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.model.MembershipViewState
import tech.playchess.replaychess.core.data.model.ResumeWhat
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.PurchaseState
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.membership.Days
import java.time.Instant
import java.util.UUID
import javax.inject.Inject

/** One sentence that floats above the screen, once. */
internal data class Notice(val text: String, val isGood: Boolean)

internal data class MembershipState(
    val view: Membership? = null,
    /** Why there is no [view]. */
    val failure: String? = null,
    val me: MeData? = null,
    val purchases: PurchaseState = PurchaseState(),
    /** The button that is working. */
    val running: MembershipAction? = null,
    val leaving: Leaving? = null,
    val notice: Notice? = null,
)

/** The membership (PR14), and what a membership from the website may change here (PR15). */
@HiltViewModel
internal class MembershipViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val purchases: PurchaseCenter,
    private val clock: ServerClock,
) : ViewModel() {
    private val mutable = MutableStateFlow(MembershipState(me = session.state.value.me, purchases = purchases.state.value))
    val state: StateFlow<MembershipState> = mutable.asStateFlow()

    /** One key for one sheet: a pause whose answer got lost is not made twice. */
    private var pauseKey = UUID.randomUUID().toString()

    val days: Days get() = Days(Instant.ofEpochMilli(clock.nowMillis()), Days.zoneOf(mutable.value.me))

    init {
        viewModelScope.launch { session.state.collect { now -> now.me?.let { me -> mutable.update { it.copy(me = me) } } } }
        viewModelScope.launch { purchases.state.collect { now -> mutable.update { it.copy(purchases = now) } } }
        viewModelScope.launch {
            api.cached(BillingApi.membership())?.let { kept -> mutable.update { if (it.view == null) it.copy(view = kept.data) else it } }
            read()
            // A purchase, a payment, a change on another device.
            session.state.map { it.entitlement }.filterNotNull().distinctUntilChanged().drop(1).collect { read() }
        }
        viewModelScope.launch {
            // The store can open while the page is there: the answer about the account came late.
            purchases.state.map { it.isOpen && it.products.isEmpty() }.distinctUntilChanged().collect { if (it) purchases.load() }
        }
    }

    fun load() {
        mutable.update { it.copy(failure = null) }
        viewModelScope.launch { read() }
    }

    private suspend fun read() {
        try {
            val view = api.send(BillingApi.membership()).data
            mutable.update { it.copy(view = view, failure = null) }
        } catch (e: ApiException) {
            val words = if (e.error.isConnectionProblem) "Check your connection and try again." else "Request failed."
            mutable.update { if (it.view == null) it.copy(failure = "$words Your plan is not affected.") else it }
        }
    }

    /** Pulled down: the payment provider, or Google Play, is asked again. */
    suspend fun refresh() {
        if (mutable.value.view?.managedBy == MembershipManager.GooglePlay) purchases.recheck()
        try {
            val answer = api.send(BillingApi.refresh()).data
            session.update { it.copy(entitlement = answer.entitlement) }
            val view = answer.membership
            if (view != null) mutable.update { it.copy(view = view, failure = null) } else read()
        } catch (_: ApiException) {
            read()
        }
    }

    fun noticeShown() = mutable.update { it.copy(notice = null) }

    private fun say(text: String, isGood: Boolean) = mutable.update { it.copy(notice = Notice(text, isGood)) }

    /** The buttons that change something at once. The others open a page or a sheet. */
    fun run(action: MembershipAction) {
        val request = when (action) {
            MembershipAction.KeepTrial, MembershipAction.Resume -> suspend { api.send(BillingApi.resume(ResumeWhat.Cancellation)).data.membership }
            MembershipAction.CancelPause, MembershipAction.ResumeNow -> suspend { api.send(BillingApi.resume(ResumeWhat.Pause)).data.membership }
            MembershipAction.KeepYearly -> suspend { api.send(BillingApi.keepYearly()).data.membership }
            else -> return
        }
        if (mutable.value.running != null) return
        mutable.update { it.copy(running = action) }
        viewModelScope.launch {
            try {
                val view = request()
                took(view)
                say(words(action, view), isGood = true)
            } catch (e: ApiException) {
                say(words(e.error), isGood = false)
            } finally {
                mutable.update { it.copy(running = null) }
            }
        }
    }

    /** The server's new state, also for the rest of the app. */
    private suspend fun took(view: Membership) {
        mutable.update { it.copy(view = view) }
        session.refresh()
    }

    private fun words(action: MembershipAction, view: Membership): String {
        val end = view.periodEnd?.let(days::short)
        return when (action) {
            MembershipAction.KeepTrial -> view.trial.endsAt?.let { "Trial kept. The first charge is on ${days.short(it)}." } ?: "Trial kept."
            MembershipAction.Resume -> end?.let { "Membership resumed. Renews $it." } ?: "Membership resumed."
            MembershipAction.KeepYearly -> "You stay on yearly."
            MembershipAction.CancelPause -> end?.let { "Pause cancelled. Renews $it." } ?: "Pause cancelled."
            else -> end?.let { "Membership resumed. Your next charge stays on $it." } ?: "Membership resumed."
        }
    }

    private fun words(error: ApiError): String = when {
        error.isConnectionProblem -> "Couldn’t reach the server. Nothing changed."
        // The server's own words for a reason it knows; everything else is one sentence.
        error.code == ApiErrorCode.CONFLICT || error.code == ApiErrorCode.NOT_FOUND -> error.message
        else -> "Request failed. Nothing changed."
    }

    // Google Play

    fun restore() {
        viewModelScope.launch {
            val answer = purchases.restore()
            when (answer) {
                PurchaseAnswer.Active -> say("Your membership is active.", isGood = true)
                PurchaseAnswer.Cancelled -> Unit
                else -> answer.message?.let { say(it, isGood = answer == PurchaseAnswer.NothingToRestore) }
            }
            if (answer in setOf(PurchaseAnswer.Active, PurchaseAnswer.BesideWeb, PurchaseAnswer.BesideStore)) read()
        }
    }

    fun checkAgain() {
        viewModelScope.launch {
            val answer = purchases.checkAgain()
            if (answer == PurchaseAnswer.Active) say("Your membership is active.", isGood = true)
            read()
        }
    }

    /** Back from the page of Google Play, where the subscription can have changed. */
    fun cameBack() {
        val view = mutable.value.view ?: return
        if (view.managedBy != MembershipManager.GooglePlay) return
        viewModelScope.launch {
            purchases.recheck()
            session.refresh()
            read()
        }
    }

    // Leaving

    fun startLeaving() {
        val view = mutable.value.view ?: return
        pauseKey = UUID.randomUUID().toString()
        mutable.update { it.copy(leaving = Leaving(view)) }
    }

    fun stopLeaving() = mutable.update { it.copy(leaving = null) }

    fun goOnLeaving() = leave { it.copy(page = Leaving.Page.Reason, problem = null) }

    fun pick(reason: CancelFeedback) = leave { it.copy(reason = reason) }

    private fun leave(change: (Leaving) -> Leaving) = mutable.update { it.copy(leaving = it.leaving?.let(change)) }

    fun pause() = working { api.send(BillingApi.pause(pauseKey)).data.membership to Leaving.Page.Paused }

    fun cancel(comment: String) {
        val leaving = mutable.value.leaving ?: return
        val reason = leaving.reason ?: return
        val offer = if (leaving.isTrial || !leaving.view.actions.pause) "none" else "pause"
        val words = comment.trim().take(LONGEST_COMMENT).ifEmpty { null }
        working { api.send(BillingApi.cancel(CancelRequest(reason, words, offer))).data.membership to Leaving.Page.Done }
    }

    private fun working(work: suspend () -> Pair<Membership, Leaving.Page>) {
        val leaving = mutable.value.leaving ?: return
        if (leaving.isWorking) return
        val isPause = leaving.page == Leaving.Page.Offer
        leave { it.copy(isWorking = true, problem = null) }
        viewModelScope.launch {
            try {
                val (view, page) = work()
                leave { it.copy(page = page, changed = view, isWorking = false) }
                // The screen below shows it at once, also when the sheet is swiped away.
                took(view)
            } catch (e: ApiException) {
                leave { it.copy(isWorking = false, problem = if (isPause) Leaving.pauseWords(e.error) else Leaving.cancelWords(e.error)) }
            }
        }
    }

    internal companion object {
        const val LONGEST_COMMENT = 1_000
    }
}

/** The sheet for leaving, with a pause as the other way (PR15). */
internal data class Leaving(
    val view: Membership,
    val page: Page = first(view),
    val reason: CancelFeedback? = null,
    val isWorking: Boolean = false,
    val problem: String? = null,
    /** The membership after the change. */
    val changed: Membership? = null,
) {
    enum class Page { Trial, Offer, Reason, Done, Paused }

    val isTrial: Boolean get() = view.state == MembershipViewState.Trial

    /** "Step 1 of 2"; null when the page is an answer. */
    val step: String?
        get() = when (page) {
            Page.Done, Page.Paused -> null
            Page.Trial, Page.Offer -> "Step 1 of 2"
            Page.Reason -> if (first(view) == Page.Reason) "Step 1 of 1" else "Step 2 of 2"
        }

    val title: String
        get() = when (page) {
            Page.Trial -> "Cancel Your Trial?"
            Page.Offer -> "Before You Cancel"
            Page.Reason -> if (isTrial) "Cancel Your Trial" else "Cancel Membership"
            Page.Done -> if (isTrial) "Trial Cancelled" else "Membership Cancelled"
            Page.Paused -> "Membership Paused"
        }

    companion object {
        fun first(view: Membership): Page = when {
            view.state == MembershipViewState.Trial -> Page.Trial
            view.actions.pause -> Page.Offer
            else -> Page.Reason
        }

        fun cancelWords(error: ApiError): String = when {
            error.code == ApiErrorCode.CONFLICT -> error.message
            error.isConnectionProblem -> "Couldn’t reach the server. You are still a member and nothing changed."
            else -> "Request failed. You are still a member and nothing changed."
        }

        fun pauseWords(error: ApiError): String = when (error.reason) {
            "trial_active" -> "A trial can’t be paused."
            "already_cancelling" -> "Resume your membership before pausing it."
            "already_paused" -> "Your membership is already paused."
            "paused_recently" -> "You can pause once a year."
            "not_active" -> "Only an active membership can be paused."
            else -> if (error.isConnectionProblem) "Couldn’t reach the server. Nothing changed." else "Request failed. Nothing changed."
        }
    }
}

internal val CancelFeedback.title: String
    get() = when (this) {
        CancelFeedback.TooExpensive -> "Too expensive"
        CancelFeedback.MissingFeatures -> "Missing features I need"
        CancelFeedback.SwitchedService -> "Switched to another service"
        CancelFeedback.Unused -> "I don’t use it enough"
        CancelFeedback.CustomerService -> "Customer service"
        CancelFeedback.LowQuality -> "Quality was not what I expected"
        CancelFeedback.TooComplex -> "Too complicated"
        CancelFeedback.Other -> "Other"
    }
