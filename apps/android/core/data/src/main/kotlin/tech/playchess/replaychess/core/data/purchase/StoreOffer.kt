package tech.playchess.replaychess.core.data.purchase

import tech.playchess.replaychess.core.data.model.PlanKey
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The words of one plan on the paywall and in onboarding (`02` sections 9.5 and 9.6, ruling R29). Every price comes from the
 * store, and a trial is named only when the store gives one.
 */
data class StoreOffer(
    val plan: StorePlan,
    /** "$5.00" */
    val price: String,
    /** "a month", "a year", "once" */
    val period: String,
    /** "Cancel any time", "About $4.17 a month" */
    val note: String,
    /** "Start 7-Day Free Trial" */
    val button: String,
    /** Next to the button: what is charged, when, and how to stop it. */
    val terms: String,
    /** The same in one line, below the button. */
    val short: String,
    val trialDays: Int?,
) {
    companion object {
        /** [now] and [zone] for the day of the first charge. */
        fun of(product: StoreProduct, now: Instant, zone: ZoneId = ZoneId.systemDefault()): StoreOffer {
            val price = product.price
            val period = when (product.plan) {
                StorePlan.Monthly -> "a month"
                StorePlan.Yearly -> "a year"
                StorePlan.Lifetime -> "once"
            }
            val note = when (product.plan) {
                StorePlan.Monthly -> "Cancel any time"
                StorePlan.Yearly -> product.monthlyPrice?.let { "About $it a month" } ?: "Billed once a year"
                StorePlan.Lifetime -> "Nothing renews"
            }
            val days = product.trialDays
            val (button, short, terms) = when {
                days != null -> {
                    val end = LONG_DAY.format(now.plus(days.toLong(), ChronoUnit.DAYS).atZone(zone))
                    val every = if (product.plan == StorePlan.Yearly) "every year" else "every month"
                    Triple(
                        "Start $days-Day Free Trial",
                        "Then $price $period from $end, unless you cancel before.",
                        "Nothing is charged today. Google Play charges $price on $end, then $every, unless you cancel before. " +
                            "Free trials are offered by Google Play, one per person.",
                    )
                }
                product.plan == StorePlan.Lifetime -> Triple(
                    "Get Lifetime Access",
                    "One payment of $price. It never renews.",
                    "One payment of $price, charged by Google Play today. It never renews.",
                )
                else -> Triple(
                    "Start Coaching",
                    "$price $period. It renews by itself until you cancel.",
                    "$price $period, charged by Google Play today. It renews by itself until you cancel. You can cancel at any time in " +
                        "Google Play.",
                )
            }
            return StoreOffer(product.plan, price, period, note, button, terms, short, days)
        }

        /** "−17%": what a year saves against twelve months. Null when it saves nothing, or without both prices. */
        fun saving(products: List<StoreProduct>): String? {
            val month = products.firstOrNull { it.plan == StorePlan.Monthly }?.amountMicros?.takeIf { it > 0 } ?: return null
            val year = products.firstOrNull { it.plan == StorePlan.Yearly }?.amountMicros ?: return null
            val percent = ((1 - year / (12.0 * month)) * 100).roundToInt()
            return if (percent > 0) "−$percent%" else null
        }

        private val LONG_DAY = DateTimeFormatter.ofPattern("d MMMM", Locale.UK)
    }
}

val StorePlan.title: String
    get() = when (this) {
        StorePlan.Monthly -> "Monthly"
        StorePlan.Yearly -> "Yearly"
        StorePlan.Lifetime -> "Lifetime"
    }

/** The page of Google Play where a membership bought there is changed or cancelled. Open it with `Navigator.openSystemURL`. */
fun playSubscriptionPage(applicationId: String, plan: PlanKey? = null): String =
    if (plan == PlanKey.Lifetime) {
        "https://play.google.com/store/account/orderhistory"
    } else {
        "https://play.google.com/store/account/subscriptions?sku=${StorePlan.SUBSCRIPTION}&package=$applicationId"
    }

/** What a membership has, in the words of our own site (`apps/web/lib/billing/copy.ts`). */
object MembershipBenefits {
    val short: List<String> = listOf(
        "Analysis of every Chess.com and Lichess game you play",
        "Your recurring mistakes, found and ranked",
        "Daily puzzles built from your own mistakes",
        "Ask the coach about any move, fair use applies",
    )

    /** Name and what you get, one line each. */
    val rows: List<Pair<String, String>> = listOf(
        "Your games" to "Auto-analysed",
        "Coach review" to "Every game",
        "Mistake Bank" to "Every mistake",
        "Weakness Profile" to "All patterns",
        "Mistake puzzles" to "New set daily",
        "Ask the coach" to "Any move, fair use",
        "Legend lessons" to "Full library",
    )
}
