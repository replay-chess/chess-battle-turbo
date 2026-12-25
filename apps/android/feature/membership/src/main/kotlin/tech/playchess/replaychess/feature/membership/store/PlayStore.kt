package tech.playchess.replaychess.feature.membership.store

import android.app.Activity
import android.content.Context
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingFlowParams.ProductDetailsParams.SubscriptionProductReplacementParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.InAppMessageParams
import com.android.billingclient.api.InAppMessageResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.queryProductDetails
import com.android.billingclient.api.queryPurchasesAsync
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.purchase.StoreClient
import tech.playchess.replaychess.core.data.purchase.StoreException
import tech.playchess.replaychess.core.data.purchase.StoreOutcome
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.StoreProblem
import tech.playchess.replaychess.core.data.purchase.StoreProduct
import tech.playchess.replaychess.core.data.purchase.StorePurchase
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlin.time.Duration.Companion.seconds

/**
 * Google Play Billing 9. It sells and lists; what a purchase is worth, and the acknowledgement, are the server's
 * (`PurchaseCenter`).
 */
@Singleton
internal class PlayStore @Inject constructor(@ApplicationContext context: Context) : StoreClient {
    private val arrivals = MutableSharedFlow<StorePurchase>(extraBufferCapacity = 8, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val updates: Flow<StorePurchase> = arrivals.asSharedFlow()

    /** The purchase that [buy] waits for. */
    private var waiting: CompletableDeferred<Answer>? = null
    private val connecting = Mutex()

    private class Answer(val result: BillingResult, val purchases: List<Purchase>)

    private val client: BillingClient by lazy {
        BillingClient.newBuilder(context)
            .setListener { result, purchases -> answered(Answer(result, purchases.orEmpty())) }
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build()
    }

    private fun answered(answer: Answer) {
        val open = waiting
        waiting = null
        if (open?.complete(answer) != true) answer.purchases.forEach { arrivals.tryEmit(it.toStorePurchase()) }
    }

    /** Every call starts here: the service of Google Play is not there at the start, and it can go away. */
    private suspend fun connect() = connecting.withLock {
        // Not `isReady`: it is true without a service when the client reconnects by itself, and then nobody learns why it failed.
        if (client.connectionState == BillingClient.ConnectionState.CONNECTED) return@withLock
        val result = withTimeoutOrNull(10.seconds) {
            suspendCancellableCoroutine<BillingResult> { waiter ->
                client.startConnection(
                    object : BillingClientStateListener {
                        override fun onBillingSetupFinished(result: BillingResult) {
                            if (waiter.isActive) waiter.resume(result)
                        }

                        override fun onBillingServiceDisconnected() = Unit
                    },
                )
            }
        } ?: throw StoreException(StoreProblem.Offline)
        result.check()
    }

    private suspend fun <T> onMain(work: suspend () -> T): T = withContext(Dispatchers.Main.immediate) { work() }

    override suspend fun products(): List<StoreProduct> = onMain {
        val details = details()
        StorePlan.entries.mapNotNull { plan -> details.firstOrNull { it.productId == plan.productId }?.toStoreProduct(plan) }
    }

    /** Subscriptions and one-time products cannot be asked for together. */
    private suspend fun details(plans: List<StorePlan> = StorePlan.entries): List<ProductDetails> {
        connect()
        return plans.groupBy { it.renews }.flatMap { (renews, group) ->
            val products = group.map { it.productId }.distinct().map { id ->
                QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(id).setProductType(if (renews) ProductType.SUBS else ProductType.INAPP).build()
            }
            val answer = client.queryProductDetails(QueryProductDetailsParams.newBuilder().setProductList(products).build())
            answer.billingResult.check()
            answer.productDetailsList.orEmpty()
        }
    }

    override suspend fun buy(activity: Activity, plan: StorePlan, account: String, withTrial: Boolean): StoreOutcome = onMain {
        val details = details(listOf(plan)).firstOrNull() ?: throw StoreException(StoreProblem.Unavailable)
        val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details)
        val offer = details.offerToken(plan, withTrial)
        if (offer != null) product.setOfferToken(offer) else if (plan.renews) throw StoreException(StoreProblem.Unavailable)
        val flow = BillingFlowParams.newBuilder().setObfuscatedAccountId(account)
        val running = if (plan.renews) purchases(ProductType.SUBS).firstOrNull { it.isPaid && it.sells(StorePlan.SUBSCRIPTION) } else null
        if (running != null) {
            val purchase = running.toStorePurchase()
            // The server does not know it yet, or it belongs to another ReplayChess account: it says which.
            if (!purchase.isAcknowledged || (purchase.account != null && purchase.account != account)) return@onMain StoreOutcome.Bought(purchase)
            // Another plan takes the place of the one that runs, never a second subscription. It is charged at the next date.
            product.setSubscriptionProductReplacementParams(
                SubscriptionProductReplacementParams.newBuilder()
                    .setOldProductId(StorePlan.SUBSCRIPTION)
                    .setReplacementMode(SubscriptionProductReplacementParams.ReplacementMode.WITHOUT_PRORATION)
                    .build(),
            )
            flow.setSubscriptionUpdateParams(
                BillingFlowParams.SubscriptionUpdateParams.newBuilder().setOldPurchaseToken(running.purchaseToken).build(),
            )
        }
        flow.setProductDetailsParamsList(listOf(product.build()))
        val answer = CompletableDeferred<Answer>()
        waiting = answer
        val end = try {
            val opened = client.launchBillingFlow(activity, flow.build())
            if (opened.responseCode == BillingResponseCode.OK) answer.await() else Answer(opened, emptyList())
        } finally {
            // Nobody waits any longer, also when the screen is gone: what is bought from now on comes through [updates].
            if (waiting === answer) waiting = null
        }
        outcome(end, plan)
    }

    private suspend fun outcome(answer: Answer, plan: StorePlan): StoreOutcome {
        when (answer.result.responseCode) {
            BillingResponseCode.USER_CANCELED -> return StoreOutcome.Cancelled
            BillingResponseCode.ITEM_ALREADY_OWNED -> {
                val owned = purchases(if (plan.renews) ProductType.SUBS else ProductType.INAPP).firstOrNull { it.sells(plan.productId) }
                return owned?.outcome() ?: throw StoreException(StoreProblem.Failed)
            }
        }
        answer.result.check()
        // A change of plan that starts later has no purchase of its own.
        return answer.purchases.firstOrNull { it.sells(plan.productId) }?.outcome() ?: StoreOutcome.Pending
    }

    private fun Purchase.outcome(): StoreOutcome = if (isPaid) StoreOutcome.Bought(toStorePurchase()) else StoreOutcome.Pending

    override suspend fun owned(): List<StorePurchase> = onMain {
        connect()
        (purchases(ProductType.SUBS) + purchases(ProductType.INAPP)).map { it.toStorePurchase() }
    }

    private suspend fun purchases(type: String): List<Purchase> {
        connect()
        val answer = client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build())
        answer.billingResult.check()
        return answer.purchasesList.filter { it.purchaseState != Purchase.PurchaseState.UNSPECIFIED_STATE }
    }

    override suspend fun showMessages(activity: Activity): Boolean = onMain {
        try {
            connect()
        } catch (_: StoreException) {
            // Nobody asked for it, so nobody hears of it.
            return@onMain false
        }
        val params = InAppMessageParams.newBuilder()
            .addInAppMessageCategoryToShow(InAppMessageParams.InAppMessageCategoryId.TRANSACTIONAL).build()
        suspendCancellableCoroutine { waiter ->
            val shown = client.showInAppMessages(activity, params) { result ->
                if (waiter.isActive) {
                    waiter.resume(result.responseCode == InAppMessageResult.InAppMessageResponseCode.SUBSCRIPTION_STATUS_UPDATED)
                }
            }
            if (shown.responseCode != BillingResponseCode.OK && waiter.isActive) waiter.resume(false)
        }
    }
}

/** Throws what the person has to know. */
private fun BillingResult.check() {
    val problem = when (responseCode) {
        BillingResponseCode.OK -> return
        BillingResponseCode.BILLING_UNAVAILABLE, BillingResponseCode.FEATURE_NOT_SUPPORTED -> StoreProblem.NotAllowed
        BillingResponseCode.SERVICE_UNAVAILABLE, BillingResponseCode.SERVICE_DISCONNECTED, BillingResponseCode.NETWORK_ERROR ->
            StoreProblem.Offline
        BillingResponseCode.ITEM_UNAVAILABLE -> StoreProblem.Unavailable
        else -> StoreProblem.Failed
    }
    throw StoreException(problem)
}
