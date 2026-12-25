package tech.playchess.replaychess.feature.membership.store

import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.StoreProduct
import tech.playchess.replaychess.core.data.purchase.StorePurchase
import java.text.NumberFormat
import java.time.Period
import java.util.Currency
import java.util.Locale

// What Google Play says, in the words of `StoreClient`.

/** Null: this plan is not for sale here. */
internal fun ProductDetails.toStoreProduct(plan: StorePlan, locale: Locale = Locale.getDefault()): StoreProduct? {
    if (!plan.renews) {
        val once = oneTimePurchaseOfferDetails ?: return null
        return StoreProduct(plan, once.formattedPrice, once.priceAmountMicros)
    }
    // The last phase is the one that goes on; free days and first prices come before it.
    val phase = offers(plan).firstOrNull { it.offerId == null }?.pricingPhases?.pricingPhaseList?.lastOrNull() ?: return null
    return StoreProduct(
        plan,
        phase.formattedPrice,
        phase.priceAmountMicros,
        monthlyPrice = if (plan == StorePlan.Yearly) monthly(phase, locale) else null,
        trialDays = offers(plan).firstNotNullOfOrNull { it.freeDays },
    )
}

/** Google Play lists an offer only for somebody who may have it. */
private fun ProductDetails.offers(plan: StorePlan) = subscriptionOfferDetails.orEmpty().filter { it.basePlanId == plan.basePlan }

private val ProductDetails.SubscriptionOfferDetails.freeDays: Int?
    get() {
        val free = pricingPhases.pricingPhaseList.firstOrNull { it.priceAmountMicros == 0L } ?: return null
        val period = runCatching { Period.parse(free.billingPeriod) }.getOrNull() ?: return null
        return (period.toTotalMonths().toInt() * 30 + period.days).takeIf { it > 0 }
    }

/** Null for a one-time product without offers, and for a plan that is not for sale. */
internal fun ProductDetails.offerToken(plan: StorePlan, withTrial: Boolean): String? {
    if (!plan.renews) return oneTimePurchaseOfferDetails?.offerToken
    val offers = offers(plan)
    return (offers.firstOrNull { withTrial && it.freeDays != null } ?: offers.firstOrNull { it.offerId == null })?.offerToken
}

private fun monthly(phase: ProductDetails.PricingPhase, locale: Locale): String? = runCatching {
    NumberFormat.getCurrencyInstance(locale).apply { currency = Currency.getInstance(phase.priceCurrencyCode) }
        .format(phase.priceAmountMicros / 12.0 / 1_000_000)
}.getOrNull()

internal val Purchase.isPaid: Boolean get() = purchaseState == Purchase.PurchaseState.PURCHASED

internal fun Purchase.sells(productId: String): Boolean = productsList.any { it.productId == productId }

internal fun Purchase.toStorePurchase() = StorePurchase(
    productId = productsList.firstOrNull()?.productId.orEmpty(),
    token = purchaseToken,
    account = accountIdentifiers?.obfuscatedAccountId,
    isPending = !isPaid,
    isAcknowledged = isAcknowledged,
)
