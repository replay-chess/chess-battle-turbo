package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable

/** Who takes the payments. `web` is our own billing. */
@Serializable(with = MembershipManager.Codec::class)
enum class MembershipManager(override val key: String) : WireKey {
    Web("web"),
    AppStore("app_store"),
    GooglePlay("google_play"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<MembershipManager>("MembershipManager", entries, Unknown)
}

@Serializable(with = MembershipViewState.Codec::class)
enum class MembershipViewState(override val key: String) : WireKey {
    Active("active"),
    ActiveYearly("active_yearly"),
    Trial("trial"),
    TrialCancelled("trial_cancelled"),
    Cancelling("cancelling"),
    Switching("switching"),
    PastDue("past_due"),
    Lifetime("lifetime"),
    Expired("expired"),
    Free("free"),
    Paused("paused"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<MembershipViewState>("MembershipViewState", entries, Unknown)
}

/** `GET /api/billing/membership`: the membership screen. */
@Serializable
data class Membership(
    val state: MembershipViewState = MembershipViewState.Unknown,
    val plan: MembershipPlan = MembershipPlan(),
    val periodEnd: String? = null,
    val cancelAtPeriodEnd: Boolean = false,
    val cancelledAt: String? = null,
    val trial: MembershipTrial = MembershipTrial(),
    val scheduledChange: PlanSwitch? = null,
    val pause: MembershipPause? = null,
    val payment: PaymentState = PaymentState(),
    /** The buttons that work now. */
    val actions: MembershipActions = MembershipActions(),
    /** Null: no membership. */
    val managedBy: MembershipManager? = null,
    /** `admin_no_membership`, `paywall_off`. */
    val notes: List<String> = emptyList(),
    val summary: String = "",
    val freshness: MembershipFreshness = MembershipFreshness(),
)

/** [interval]: `month`, `year` or null. */
@Serializable
data class MembershipPlan(
    val key: PlanKey? = null,
    val name: String? = null,
    val priceCents: Int? = null,
    val currency: String = "USD",
    val interval: String? = null,
)

@Serializable
data class MembershipTrial(
    val active: Boolean = false,
    val used: Boolean = false,
    val startedAt: String? = null,
    val endsAt: String? = null,
    val day: Int? = null,
    val daysLeft: Int = 0,
)

@Serializable
data class PlanSwitch(val planKey: PlanKey = PlanKey.Unknown, val effectiveAt: String = "")

/** [phase]: `scheduled` or `active`. */
@Serializable
data class MembershipPause(val phase: String, val from: String = "", val until: String = "")

@Serializable
data class PaymentState(val lastFailedAt: String? = null, val reason: String? = null, val nextRetryAt: String? = null)

@Serializable
data class MembershipActions(
    val switchTo: List<PlanKey> = emptyList(),
    val cancel: Boolean = false,
    val resume: Boolean = false,
    val keepYearly: Boolean = false,
    val pause: Boolean = false,
    val cancelPause: Boolean = false,
    val resumeNow: Boolean = false,
    val updatePayment: Boolean = false,
    val portal: Boolean = false,
    val renew: Boolean = false,
    val startTrial: Boolean = false,
)

@Serializable
data class MembershipFreshness(val source: String = "db", val subscriptionUpdatedAt: String? = null)

/** `GET /api/billing/details`: card and invoices of a web membership. [degraded]: the provider did not answer. */
@Serializable
data class BillingDetails(
    val card: PaymentCard? = null,
    val invoices: LenientList<Invoice> = emptyList(),
    val degraded: Boolean = false,
)

@Serializable
data class PaymentCard(
    val network: String = "",
    val last4: String = "",
    val expMonth: String = "",
    val expYear: String = "",
    val declined: Boolean = false,
)

@Serializable(with = InvoiceStatus.Codec::class)
enum class InvoiceStatus(override val key: String) : WireKey {
    Paid("paid"),
    Failed("failed"),
    NoCharge("no_charge"),
    Refunded("refunded"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<InvoiceStatus>("InvoiceStatus", entries, Unknown)
}

@Serializable
data class Invoice(
    val paymentId: String,
    val date: String,
    val description: String = "",
    val amountCents: Int = 0,
    val currency: String = "USD",
    val status: InvoiceStatus = InvoiceStatus.Unknown,
    /** Null: there is no PDF. Get it with `BillingApi.invoice`. */
    val invoiceUrl: String? = null,
)

/** `POST /api/billing/refresh`. */
@Serializable
data class RefreshedBilling(
    val entitlement: Entitlement,
    val refreshed: Boolean = false,
    val scheduledChange: RefreshedPlanSwitch? = null,
    val membership: Membership? = null,
)

@Serializable
data class RefreshedPlanSwitch(val productId: String = "", val planKey: PlanKey? = null, val effectiveAt: String = "")

/** Body of `POST /api/billing/iap/google`. */
@Serializable
data class GooglePurchase(val productId: String, val purchaseToken: String)

/**
 * The answer to a purchase. Only after it may the app acknowledge the purchase to Google.
 *
 * [PurchaseResult.BesideWeb] and [PurchaseResult.BesideStore]: it counts, and another membership runs beside it.
 */
@Serializable
data class AppliedPurchase(val entitlement: Entitlement, val membership: Membership, val purchase: Purchase)

@Serializable
data class Purchase(
    val store: MembershipManager = MembershipManager.Unknown,
    val plan: PlanKey = PlanKey.Unknown,
    val status: SubscriptionStatus = SubscriptionStatus.Unknown,
    val result: PurchaseResult = PurchaseResult.Unknown,
)

@Serializable(with = PurchaseResult.Codec::class)
enum class PurchaseResult(override val key: String) : WireKey {
    Applied("applied"),
    BesideWeb("beside_web"),
    BesideStore("beside_store"),
    Pending("pending"),
    NotActive("not_active"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<PurchaseResult>("PurchaseResult", entries, Unknown)
}

@Serializable(with = CancelFeedback.Codec::class)
enum class CancelFeedback(override val key: String) : WireKey {
    TooExpensive("too_expensive"),
    MissingFeatures("missing_features"),
    SwitchedService("switched_service"),
    Unused("unused"),
    CustomerService("customer_service"),
    LowQuality("low_quality"),
    TooComplex("too_complex"),
    Other("other"),
    ;

    internal object Codec : WireEnumSerializer<CancelFeedback>("CancelFeedback", entries, Other)
}

/** Body of `POST /api/subscription/cancel`. [offerShown]: `pause`, `yearly`, `both` or `none`. */
@Serializable
data class CancelRequest(val feedback: CancelFeedback, val comment: String? = null, val offerShown: String = "none")

/** [message] is a finished sentence for the screen. */
@Serializable
data class MembershipAnswer(val membership: Membership, val message: String = "")

@Serializable(with = ResumeWhat.Codec::class)
enum class ResumeWhat(override val key: String) : WireKey {
    Cancellation("cancellation"),
    Pause("pause"),
    ;

    internal object Codec : WireEnumSerializer<ResumeWhat>("ResumeWhat", entries, Cancellation)
}

@Serializable
data class ResumeRequest(val what: ResumeWhat? = null)

@Serializable
data class PauseRequest(val months: Int = 1)

@Serializable
data class MembershipOnly(val membership: Membership)
