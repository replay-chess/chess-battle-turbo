package tech.playchess.replaychess.core.data.purchase

import android.app.Activity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.BillingApi
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.GooglePurchase
import tech.playchess.replaychess.core.data.model.PurchaseResult
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me

sealed interface StoreOffers {
    data object Loading : StoreOffers

    data class Ready(val products: List<StoreProduct>) : StoreOffers

    /** The store does not answer, or it sells nothing here. */
    data object Unavailable : StoreOffers
}

sealed interface StoreActivity {
    data object None : StoreActivity

    data class Buying(val plan: StorePlan) : StoreActivity

    data object Restoring : StoreActivity

    /** Paid; the server is asked. */
    data object Activating : StoreActivity
}

/** Where the person was: the `source` of the web's checkout events. */
enum class PurchaseSource(val key: String) { Onboarding("onboarding"), Paywall("paywall"), Renew("renew") }

/** How a purchase or a restore ended. [message]: what the person reads; null when nothing has to be said. */
enum class PurchaseAnswer(val message: String?) {
    /** A member now. */
    Active(null),

    /** Bought, but another membership of this person runs as well: they pay twice. */
    BesideWeb("You also have a membership from another place, and both are charged. Cancel one of them."),
    BesideStore("You also have a membership in another store, and both are charged. Cancel one of them."),

    /** The payment takes longer, or somebody has to approve it. The membership starts by itself later. */
    WaitingForApproval("Waiting for approval. Your membership starts once it’s approved."),
    Cancelled(null),

    /** Paid, but the server has not taken it yet. */
    NotActivated("Your payment went through. We’re activating your membership."),

    /** The purchase belongs to another ReplayChess account. */
    OtherAccount("This purchase belongs to another ReplayChess account."),
    NothingToRestore("No purchases to restore."),
    NotAllowed("Google Play can’t take purchases on this phone. Check that you’re signed in to Google Play."),
    Offline("Couldn’t reach Google Play. Check your connection and try again."),
    Unavailable("This plan is not available right now."),
    Failed("Payment didn’t go through. You weren’t charged."),
}

data class PurchaseState(
    /** False hides every price and every buy button (ruling R11). */
    val isOpen: Boolean = false,
    val offers: StoreOffers = StoreOffers.Loading,
    val activity: StoreActivity = StoreActivity.None,
    /** A purchase was asked for and its payment is not finished. */
    val isWaitingForApproval: Boolean = false,
    /** Paid, and the server could not be reached or refused for now. */
    val hasUnsentPurchase: Boolean = false,
) {
    val products: List<StoreProduct> get() = (offers as? StoreOffers.Ready)?.products.orEmpty()

    fun product(plan: StorePlan): StoreProduct? = products.firstOrNull { it.plan == plan }
}

/**
 * Buys, restores and unlocks (`02` section 9.4). One for the whole app: `services.purchases`.
 *
 * The server decides what a purchase is worth: the token of Google Play goes there, the server acknowledges it, and the
 * answer's entitlement goes into the session. A purchase whose answer got lost is still not acknowledged, so it is sent again
 * when the app comes to the front, after a sign-in, and with "Check Again".
 *
 * @param isEnabled the build's switch for store purchases (ruling R11)
 */
class PurchaseCenter(
    private val isEnabled: Boolean,
    private val store: StoreClient,
    private val api: ApiClient,
    private val session: SessionStore,
    private val analytics: Analytics,
    private val scope: CoroutineScope,
) {
    /** What the store answered, with the free days it would give. The account can have used its own already. */
    @Volatile
    private var raw: List<StoreProduct> = emptyList()
    private val mutable = MutableStateFlow(PurchaseState())
    val state: StateFlow<PurchaseState> = mutable.asStateFlow()

    /** One purchase goes to the server at a time. */
    private val sending = Mutex()
    private var started = false

    /** The server's switch: it gives no account token while it takes no purchases. */
    private val account: String? get() = session.state.value.me?.user?.storeToken?.takeIf { isEnabled }

    private val person: String? get() = session.state.value.me?.user?.ref

    /** One free trial per person: the server remembers the ones of our site and of other stores. */
    private val mayTry: Boolean get() = session.state.value.entitlement?.trial?.eligible == true

    init {
        look()
    }

    /** Listens to the store from now on. Call it once, at launch. */
    @Synchronized
    fun start(foreground: StateFlow<Boolean>) {
        if (started) return
        started = true
        scope.launch {
            // Whoever signs in gets the purchases that were made for them.
            session.state.map { state -> state.me?.user?.storeToken }.distinctUntilChanged().collectLatest { token ->
                mutable.update { it.copy(isWaitingForApproval = false, hasUnsentPurchase = false) }
                look()
                if (token != null) recheck()
            }
        }
        scope.launch { session.state.map { it.entitlement?.trial?.eligible }.distinctUntilChanged().collect { look() } }
        if (!isEnabled) return
        scope.launch { store.updates.collect { purchase -> if (isMine(purchase)) take(purchase) } }
        scope.launch { foreground.collect { visible -> if (visible) recheck() } }
    }

    private fun look() {
        val open = account != null
        val products = if (mayTry) raw else raw.map { it.copy(trialDays = null) }
        mutable.update { now ->
            now.copy(isOpen = open, offers = if (now.offers is StoreOffers.Ready) StoreOffers.Ready(products) else now.offers)
        }
    }

    // The products

    suspend fun load() {
        if (!isEnabled) return mutable.update { it.copy(offers = StoreOffers.Unavailable) }
        mutable.update { if (it.offers is StoreOffers.Ready) it else it.copy(offers = StoreOffers.Loading) }
        val products = try {
            store.products()
        } catch (_: StoreException) {
            emptyList()
        }
        if (products.isEmpty()) {
            return mutable.update { if (it.offers is StoreOffers.Ready) it else it.copy(offers = StoreOffers.Unavailable) }
        }
        raw = products
        mutable.update { it.copy(offers = StoreOffers.Ready(products)) }
        look()
    }

    // Buying

    suspend fun buy(activity: Activity, plan: StorePlan, source: PurchaseSource): PurchaseAnswer {
        val account = account ?: return PurchaseAnswer.Unavailable
        val isTrial = mutable.value.product(plan)?.trialDays != null
        return busy(StoreActivity.Buying(plan)) {
            analytics.track("checkout_started", mapOf("source" to source.key, "plan" to plan.key, "is_trial" to isTrial))
            when (val outcome = store.buy(activity, plan, account, withTrial = isTrial)) {
                StoreOutcome.Cancelled -> PurchaseAnswer.Cancelled
                StoreOutcome.Pending -> {
                    mutable.update { it.copy(isWaitingForApproval = true) }
                    PurchaseAnswer.WaitingForApproval
                }
                is StoreOutcome.Bought -> {
                    mutable.update { it.copy(activity = StoreActivity.Activating) }
                    send(outcome.purchase)
                }
            }
        }
    }

    suspend fun restore(): PurchaseAnswer {
        if (account == null) return PurchaseAnswer.Unavailable
        return busy(StoreActivity.Restoring) { sendOwned() }
    }

    /** "Check Again" after a purchase that the server has not taken yet. */
    suspend fun checkAgain(): PurchaseAnswer = busy(StoreActivity.Activating) {
        val answer = if (account == null) PurchaseAnswer.NothingToRestore else sendOwned()
        if (answer != PurchaseAnswer.NothingToRestore) return@busy answer
        session.refresh()
        if (session.state.value.entitlement?.entitled == true) PurchaseAnswer.Active else answer
    }

    /** Shows the server every purchase of this Google account. */
    private suspend fun sendOwned(): PurchaseAnswer {
        val owned = store.owned()
        val mine = owned.filter(::isMine)
        saw(mine)
        if (owned.isEmpty()) return PurchaseAnswer.NothingToRestore
        if (mine.isEmpty()) return PurchaseAnswer.OtherAccount
        val paid = mine.filterNot { it.isPending }
        var last = if (paid.isEmpty()) PurchaseAnswer.WaitingForApproval else PurchaseAnswer.NothingToRestore
        for (purchase in paid) {
            last = send(purchase)
            if (last == PurchaseAnswer.Active) break
        }
        return last
    }

    /**
     * Looks for purchases that the server does not know yet, without asking the person anything: a payment that was approved
     * later, one whose answer got lost, one made on the page of Google Play.
     */
    suspend fun recheck() {
        if (account == null || mutable.value.activity != StoreActivity.None) return
        val owned = try {
            store.owned().filter(::isMine)
        } catch (_: StoreException) {
            return
        }
        saw(owned)
        val isMember = session.state.value.entitlement?.entitled == true
        for (purchase in owned) if (!purchase.isAcknowledged || !isMember) take(purchase)
    }

    /** What Google Play has for this person. A payment that was declined or given back is not waited for any longer. */
    private fun saw(mine: List<StorePurchase>) {
        val isMember = session.state.value.entitlement?.entitled == true
        val isUnsent = mine.any { !it.isPending && !(it.isAcknowledged && isMember) }
        mutable.update { it.copy(isWaitingForApproval = mine.any(StorePurchase::isPending), hasUnsentPurchase = it.hasUnsentPurchase && isUnsent) }
    }

    /** Google Play's own message about a payment that failed. */
    suspend fun showMessages(activity: Activity) {
        if (account == null) return
        if (store.showMessages(activity)) session.refresh()
    }

    private fun isMine(purchase: StorePurchase): Boolean = purchase.account == null || purchase.account == account

    private suspend fun take(purchase: StorePurchase) {
        if (purchase.isPending) return mutable.update { it.copy(isWaitingForApproval = true) }
        if (account != null) send(purchase)
    }

    private suspend fun busy(activity: StoreActivity, work: suspend () -> PurchaseAnswer): PurchaseAnswer {
        while (true) {
            val before = mutable.value
            if (before.activity != StoreActivity.None) return PurchaseAnswer.Cancelled
            if (mutable.compareAndSet(before, before.copy(activity = activity))) break
        }
        return try {
            work()
        } catch (e: StoreException) {
            when (e.problem) {
                StoreProblem.Unavailable -> PurchaseAnswer.Unavailable
                StoreProblem.NotAllowed -> PurchaseAnswer.NotAllowed
                StoreProblem.Offline -> PurchaseAnswer.Offline
                StoreProblem.Failed -> PurchaseAnswer.Failed
            }
        } finally {
            mutable.update { it.copy(activity = StoreActivity.None) }
        }
    }

    // The server

    /** In the scope of the app: the server hears of a payment also when the person closes the screen meanwhile. */
    private suspend fun send(purchase: StorePurchase): PurchaseAnswer {
        val buyer = person
        return scope.async { sending.withLock { tell(purchase, buyer) } }.await()
    }

    private suspend fun tell(purchase: StorePurchase, buyer: String?): PurchaseAnswer {
        // Somebody else has signed in: nothing of this is about them.
        if (person != buyer) return PurchaseAnswer.Cancelled
        val answer = try {
            api.send(BillingApi.applyGooglePurchase(GooglePurchase(purchase.productId, purchase.token))).data
        } catch (e: ApiException) {
            return if (person == buyer) refused(e.error) else PurchaseAnswer.Cancelled
        }
        if (person != buyer) return PurchaseAnswer.Cancelled
        unlock(answer.entitlement, buyer)
        mutable.update { it.copy(hasUnsentPurchase = false, isWaitingForApproval = answer.purchase.result == PurchaseResult.Pending) }
        session.refresh()
        // A copy of the server that is a moment behind must not take the membership away again.
        if (answer.entitlement.entitled && session.state.value.entitlement?.entitled == false) unlock(answer.entitlement, buyer)
        return when (answer.purchase.result) {
            PurchaseResult.Applied, PurchaseResult.Unknown ->
                if (answer.entitlement.entitled) PurchaseAnswer.Active else PurchaseAnswer.NothingToRestore
            PurchaseResult.BesideWeb -> PurchaseAnswer.BesideWeb
            PurchaseResult.BesideStore -> PurchaseAnswer.BesideStore
            PurchaseResult.Pending -> PurchaseAnswer.WaitingForApproval
            PurchaseResult.NotActive -> PurchaseAnswer.NothingToRestore
        }
    }

    private fun refused(error: ApiError): PurchaseAnswer {
        val isOther = error.code == ApiErrorCode.CONFLICT && error.reason in setOf("purchase_in_use", "purchase_unbound")
        // Everything else stays not acknowledged, so it is sent again.
        mutable.update { it.copy(hasUnsentPurchase = !isOther) }
        return if (isOther) PurchaseAnswer.OtherAccount else PurchaseAnswer.NotActivated
    }

    private fun unlock(entitlement: Entitlement, buyer: String?) =
        session.update { if (it.user.ref == buyer) it.copy(entitlement = entitlement) else it }
}
