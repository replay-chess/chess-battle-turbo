package tech.playchess.replaychess.feature.membership.paywall

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.PurchaseSource
import tech.playchess.replaychess.core.data.purchase.PurchaseState
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.StoreOffer
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.feature.membership.Days
import java.time.Instant

/** What the banner below the header says. */
internal data class PaywallNotice(val text: String, val tone: RcBannerTone, val help: Help? = null) {
    enum class Help { CheckAgain, ManageInStore, OpenMembership }
}

internal enum class PaywallPage {
    /** The plans, with a button. */
    Offers,

    /** Nothing is for sale here: what a membership has, and no more (ruling R11). */
    Closed,

    /** A membership that only has to be resumed, or paid in the store. */
    Elsewhere,

    /** Bought. */
    Welcome,
}

internal data class PaywallState(
    val reason: PaywallReason,
    val page: PaywallPage = PaywallPage.Offers,
    val notice: PaywallNotice? = null,
    val plan: StorePlan = StorePlan.Monthly,
    val purchases: PurchaseState = PurchaseState(),
    val entitlement: Entitlement? = null,
    /** The words of [plan]. Null while the store has not answered. */
    val offer: StoreOffer? = null,
) {
    val isBusy: Boolean get() = purchases.activity != StoreActivity.None
    val isRestoring: Boolean get() = purchases.activity == StoreActivity.Restoring
    val isBuying: Boolean get() = isBusy && !isRestoring
    val isTrial: Boolean get() = entitlement?.trial?.active == true

    /** The payment went through, or waits for approval: Google Play would refuse a second one, or take money twice. */
    val hasPurchase: Boolean
        get() = page == PaywallPage.Offers && (purchases.isWaitingForApproval || offer != null && notice?.help == PaywallNotice.Help.CheckAgain)
}

/** The paywall (PW1): why it is there, the plans of the store, and every way a purchase can end. */
@HiltViewModel(assistedFactory = PaywallViewModel.Factory::class)
internal class PaywallViewModel @AssistedInject constructor(
    @Assisted private val reason: PaywallReason,
    /** The web path of the page behind it. */
    @Assisted private val returnTo: String?,
    private val session: SessionStore,
    private val purchases: PurchaseCenter,
    private val clock: ServerClock,
    private val haptics: Haptics,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(reason: PaywallReason, returnTo: String?): PaywallViewModel
    }

    private val isMember: Boolean get() = session.state.value.entitlement?.let { it.member && reason != PaywallReason.Paused } == true

    /** Somebody with a membership followed a link to the prices. */
    private val wasMember = isMember
    private var isDone = false
    private val mutable = MutableStateFlow(PaywallState(reason, notice = why()))
    val state: StateFlow<PaywallState> = mutable.asStateFlow()

    init {
        viewModelScope.launch { purchases.state.collect { refresh() } }
        viewModelScope.launch {
            session.state.collect {
                // An approval, or a membership from another device.
                if (isMember && !wasMember && !isDone) {
                    isDone = true
                    mutable.update { it.copy(notice = null) }
                }
                refresh()
            }
        }
        // The store can open while the page is there: the answer about the account came late.
        viewModelScope.launch { purchases.state.map { it.isOpen }.distinctUntilChanged().collect { if (it) load() } }
    }

    private val days: Days get() = Days(Instant.ofEpochMilli(clock.nowMillis()), Days.zoneOf(session.state.value.me))

    private fun refresh() = mutable.update { state ->
        val store = purchases.state.value
        state.copy(
            page = page(store),
            notice = if (state.notice.isOver(store)) why() else state.notice,
            purchases = store,
            entitlement = session.state.value.entitlement,
            plan = state.plan.takeIf { store.products.isEmpty() || store.product(it) != null } ?: store.products.first().plan,
        ).withOffer()
    }

    /** The payment that it is about was declined, or given back. */
    private fun PaywallNotice?.isOver(store: PurchaseState): Boolean =
        this?.text == PurchaseAnswer.WaitingForApproval.message && !store.isWaitingForApproval ||
            this?.help == PaywallNotice.Help.CheckAgain && !store.hasUnsentPurchase

    private fun PaywallState.withOffer() = copy(offer = purchases.product(plan)?.let { StoreOffer.of(it, days.now, days.zone) })

    private fun page(store: PurchaseState): PaywallPage = when {
        isDone -> PaywallPage.Welcome
        wasMember -> PaywallPage.Elsewhere
        // The store has the membership and could not charge for it: a second one would not help.
        reason == PaywallReason.Paused || reason == PaywallReason.PaymentFailed && isInPlay -> PaywallPage.Elsewhere
        store.isOpen -> PaywallPage.Offers
        else -> PaywallPage.Closed
    }

    private val isInPlay: Boolean get() = session.state.value.entitlement?.managedBy == "google_play"

    /** What brought the person here. */
    private fun why(): PaywallNotice {
        if (wasMember) return info("You have a membership already. Everything below is yours.").copy(help = PaywallNotice.Help.OpenMembership)
        val isTournament = returnTo.orEmpty().let { it.startsWith("/tournament") || it.startsWith("/t/") }
        return when (reason) {
            PaywallReason.Required, PaywallReason.TrialAvailable, PaywallReason.TrialUsed ->
                info(if (isTournament) "Tournaments need a membership." else "Coaching needs a membership.")
            PaywallReason.Expired -> {
                val end = session.state.value.entitlement?.currentPeriodEnd?.takeIf { it.isoMillis() != null && days.isOver(it) }
                info("Your membership ${end?.let { "ended on ${days.long(it)}" } ?: "has ended"}. Renew to pick up where you left off.")
            }
            PaywallReason.PaymentFailed ->
                if (isInPlay) {
                    PaywallNotice(
                        "Google Play couldn’t take your last payment, so your membership is on hold. Update your payment method there and it " +
                            "goes on.",
                        RcBannerTone.Warn,
                        PaywallNotice.Help.ManageInStore,
                    )
                } else {
                    PaywallNotice(
                        "Your last payment didn’t go through, and your membership has ended. You can start it again here.", RcBannerTone.Warn,
                    )
                }
            PaywallReason.Paused ->
                info("Your membership is paused. Resume it and everything is back at once.").copy(help = PaywallNotice.Help.OpenMembership)
        }
    }

    private fun info(text: String) = PaywallNotice(text, RcBannerTone.Info)

    fun load() {
        refresh()
        if (mutable.value.page != PaywallPage.Offers || !purchases.state.value.isOpen) return
        viewModelScope.launch {
            purchases.load()
            val store = purchases.state.value
            when {
                store.hasUnsentPurchase -> show(PurchaseAnswer.NotActivated)
                store.isWaitingForApproval -> show(PurchaseAnswer.WaitingForApproval)
            }
        }
    }

    fun pick(plan: StorePlan) = mutable.update {
        it.copy(plan = plan, notice = it.notice?.takeIf { old -> old.tone != RcBannerTone.Bad }).withOffer()
    }

    fun buy(activity: Activity) {
        val source = if (reason == PaywallReason.TrialAvailable || reason == PaywallReason.Required) PurchaseSource.Paywall else PurchaseSource.Renew
        viewModelScope.launch { show(purchases.buy(activity, mutable.value.plan, source)) }
    }

    fun restore() {
        viewModelScope.launch { show(purchases.restore()) }
    }

    fun checkAgain() {
        viewModelScope.launch { show(purchases.checkAgain()) }
    }

    /** Back from the page of Google Play, where the payment can have been repaired. */
    fun cameBack() {
        viewModelScope.launch {
            purchases.recheck()
            session.refresh()
        }
    }

    private fun show(answer: PurchaseAnswer) {
        val words = answer.message.orEmpty()
        val notice = when (answer) {
            PurchaseAnswer.Cancelled -> return
            PurchaseAnswer.Active -> null
            PurchaseAnswer.BesideWeb -> PaywallNotice(words, RcBannerTone.Warn, PaywallNotice.Help.OpenMembership)
            PurchaseAnswer.BesideStore -> PaywallNotice(words, RcBannerTone.Warn, PaywallNotice.Help.ManageInStore)
            PurchaseAnswer.WaitingForApproval -> PaywallNotice(words, RcBannerTone.Warn)
            PurchaseAnswer.NotActivated -> PaywallNotice(words, RcBannerTone.Warn, PaywallNotice.Help.CheckAgain)
            PurchaseAnswer.NothingToRestore -> info(words)
            PurchaseAnswer.OtherAccount, PurchaseAnswer.NotAllowed, PurchaseAnswer.Offline, PurchaseAnswer.Unavailable, PurchaseAnswer.Failed ->
                PaywallNotice(words, RcBannerTone.Bad)
        }
        if (answer in setOf(PurchaseAnswer.Active, PurchaseAnswer.BesideWeb, PurchaseAnswer.BesideStore)) {
            isDone = true
            haptics.perform(HapticCue.Achievement)
        }
        mutable.update { it.copy(notice = notice) }
        refresh()
    }
}
