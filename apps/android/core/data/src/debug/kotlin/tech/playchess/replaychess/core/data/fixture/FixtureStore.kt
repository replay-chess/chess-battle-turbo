package tech.playchess.replaychess.core.data.fixture

import android.app.Activity
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import tech.playchess.replaychess.core.data.purchase.StoreClient
import tech.playchess.replaychess.core.data.purchase.StoreException
import tech.playchess.replaychess.core.data.purchase.StoreOutcome
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.StoreProblem
import tech.playchess.replaychess.core.data.purchase.StoreProduct
import tech.playchess.replaychess.core.data.purchase.StorePurchase

/** The store of fixture mode and of tests: the products of `docs/native/store/play-store.md` section 8, no payment. */
class FixtureStore(
    private val behaviour: Behaviour = Behaviour.Buys,
    private val pauseMillis: Long = 500,
    owned: List<StorePurchase> = emptyList(),
) : StoreClient {
    /** What happens on "buy" and "restore". `--es rc_store pending` chooses it for a start of the app. */
    enum class Behaviour(val key: String) {
        Buys("buys"),

        /** The Google account has used its free trial. */
        NoTrial("notrial"),
        Pending("pending"),
        Cancels("cancels"),
        Fails("fails"),
        Empty("empty"),
        Offline("offline"),

        /** Asks for the products for ever. */
        Slow("slow"),

        /** "Restore" finds a purchase for another account. */
        Other("other"),
        ;

        companion object {
            fun of(key: String?): Behaviour = if (key == null) Buys else entries.first { it.key == key }
        }
    }

    private val mine = MutableStateFlow(owned)
    override val updates = MutableSharedFlow<StorePurchase>(extraBufferCapacity = 8)

    override suspend fun products(): List<StoreProduct> {
        delay(if (behaviour == Behaviour.Slow) Long.MAX_VALUE else pauseMillis / 2)
        return when (behaviour) {
            Behaviour.Empty -> emptyList()
            Behaviour.Offline -> throw StoreException(StoreProblem.Offline)
            Behaviour.NoTrial -> PRODUCTS.map { it.copy(trialDays = null) }
            else -> PRODUCTS
        }
    }

    override suspend fun buy(activity: Activity, plan: StorePlan, account: String, withTrial: Boolean): StoreOutcome {
        delay(pauseMillis)
        return when (behaviour) {
            Behaviour.Pending -> {
                // Google Play lists it from now on.
                mine.update { it + purchase(plan, account).copy(isPending = true) }
                StoreOutcome.Pending
            }
            Behaviour.Cancels -> StoreOutcome.Cancelled
            Behaviour.Fails -> throw StoreException(StoreProblem.Failed)
            Behaviour.Offline -> throw StoreException(StoreProblem.Offline)
            else -> {
                val bought = purchase(plan, account)
                mine.update { it + bought }
                StoreOutcome.Bought(bought)
            }
        }
    }

    override suspend fun owned(): List<StorePurchase> = when (behaviour) {
        Behaviour.Offline -> throw StoreException(StoreProblem.Offline)
        Behaviour.Other -> listOf(purchase(StorePlan.Yearly, account = "somebody-else"))
        else -> mine.value
    }

    /** A purchase arrives from outside: a payment that was approved later. */
    suspend fun arrive(purchase: StorePurchase) {
        mine.update { list -> list.filter { it.token != purchase.token } + purchase }
        updates.emit(purchase)
    }

    /** The payment was declined, or given back. */
    fun takeBack() {
        mine.value = emptyList()
    }

    companion object {
        val PRODUCTS = listOf(
            StoreProduct(StorePlan.Monthly, price = "$5.00", amountMicros = 5_000_000, trialDays = 7),
            StoreProduct(StorePlan.Yearly, price = "$50.00", amountMicros = 50_000_000, monthlyPrice = "$4.17", trialDays = 7),
            StoreProduct(StorePlan.Lifetime, price = "$200.00", amountMicros = 200_000_000),
        )

        fun purchase(plan: StorePlan, account: String? = null, acknowledged: Boolean = false) =
            StorePurchase(plan.productId, token = "fixture.${plan.key}", account = account, isAcknowledged = acknowledged)
    }
}
