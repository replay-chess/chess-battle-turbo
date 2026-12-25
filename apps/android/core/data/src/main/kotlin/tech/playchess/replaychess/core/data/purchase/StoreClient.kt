package tech.playchess.replaychess.core.data.purchase

import android.app.Activity
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow

/** The three things that are sold (`02` section 9.4). [productId] and [basePlan] are the names in Play Console. */
enum class StorePlan(val key: String, val productId: String, val basePlan: String?) {
    Monthly("monthly", "coaching", "monthly"),
    Yearly("yearly", "coaching", "yearly"),
    Lifetime("lifetime", "coaching_lifetime", null),
    ;

    /** It renews by itself. */
    val renews: Boolean get() = this != Lifetime

    companion object {
        /** The subscription that holds both base plans. */
        const val SUBSCRIPTION = "coaching"
    }
}

/** A plan as Google Play sells it to this person. Every price is the store's own text (ruling R29). */
data class StoreProduct(
    val plan: StorePlan,
    /** "$5.00", "5,99 €" */
    val price: String,
    /** The price in millionths of its currency. */
    val amountMicros: Long,
    /** A yearly price divided by twelve, in the store's own form. */
    val monthlyPrice: String? = null,
    /** The free days that Google Play gives this Google account. Null: none, or used already. */
    val trialDays: Int? = null,
)

/** Something this Google account has bought. */
data class StorePurchase(
    val productId: String,
    /** What the server checks. It opens a membership: never log it. */
    val token: String,
    /** Whom the app bought it for. Null when it was not bought inside the app. */
    val account: String?,
    /** Not paid yet: cash, a slow card, or somebody who has to approve it. */
    val isPending: Boolean = false,
    /** The server has recorded it. Google refunds what nobody acknowledges within three days. */
    val isAcknowledged: Boolean = false,
) {
    override fun toString() = "StorePurchase($productId, pending=$isPending, acknowledged=$isAcknowledged)"
}

sealed interface StoreOutcome {
    data class Bought(val purchase: StorePurchase) : StoreOutcome

    /** The payment takes longer. The purchase arrives in [StoreClient.updates] or [StoreClient.owned]. */
    data object Pending : StoreOutcome

    data object Cancelled : StoreOutcome
}

enum class StoreProblem {
    /** The store does not know the product, or sells nothing on this device. */
    Unavailable,

    /** No purchases on this phone: no Google account, or they are switched off. */
    NotAllowed,
    Offline,
    Failed,
}

class StoreException(val problem: StoreProblem) : Exception(problem.name)

/** Google Play. `PlayStore` of `:feature:membership` is the real one; fixture mode and tests have their own. */
interface StoreClient {
    /** Purchases that finish while the app runs and nobody waits for them. */
    val updates: Flow<StorePurchase>

    /** In the order of [StorePlan]. Empty when the store knows none of them. Throws [StoreException]. */
    suspend fun products(): List<StoreProduct>

    /**
     * Opens the sheet of Google Play over [activity]. [account]: `user.storeToken`. [withTrial] false takes the plan without
     * its free days. Throws [StoreException].
     */
    suspend fun buy(activity: Activity, plan: StorePlan, account: String, withTrial: Boolean): StoreOutcome

    /** What this Google account owns now, pending purchases too. Throws [StoreException]. */
    suspend fun owned(): List<StorePurchase>

    /** Lets Google Play say that a payment failed, with a button to repair it. True: something has changed since. */
    suspend fun showMessages(activity: Activity): Boolean = false
}

/** Sells nothing: previews, tests, and an app without a store. */
object UnavailableStore : StoreClient {
    override val updates: Flow<StorePurchase> = emptyFlow()

    override suspend fun products(): List<StoreProduct> = emptyList()

    override suspend fun buy(activity: Activity, plan: StorePlan, account: String, withTrial: Boolean): StoreOutcome =
        throw StoreException(StoreProblem.Unavailable)

    override suspend fun owned(): List<StorePurchase> = emptyList()
}
