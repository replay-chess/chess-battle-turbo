package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable

/** `GET /api/me` (`01` Appendix A, `me.ts`). Times are ISO 8601 text, as everywhere in the API. */
@Serializable
data class MeData(
    val user: MeUser,
    val entitlement: Entitlement,
    /** Feature flags. Read them with [flag]: a missing flag is off. */
    val flags: Map<String, Boolean> = emptyMap(),
    val buildId: String = "",
    val onboarding: OnboardingView? = null,
    val accounts: List<MeAccount> = emptyList(),
    val import: MeImport? = null,
    val badges: Badges? = null,
    /** The `?v=` of public catalogue reads, which never change for one version. Null: leave `v` out. */
    val catalogVersion: String? = null,
) {
    fun flag(name: String): Boolean = flags[name] == true
}

@Serializable
data class MeUser(
    val ref: String,
    val code: String = "",
    val name: String = "",
    val email: String = "",
    val avatarUrl: String? = null,
    val role: UserRole = UserRole.User,
    val onboarded: Boolean = false,
    val ratingLabel: String? = null,
    val timeZone: String? = null,
    /** This account's id for the store (`obfuscatedAccountId` of Play Billing). Null: show no buy button. */
    val storeToken: String? = null,
)

@Serializable(with = UserRole.Codec::class)
enum class UserRole(override val key: String) : WireKey {
    User("user"),
    Admin("admin"),
    ;

    internal object Codec : WireEnumSerializer<UserRole>("UserRole", entries, User)
}

@Serializable(with = MembershipState.Codec::class)
enum class MembershipState(override val key: String) : WireKey {
    Member("member"),
    Trial("trial"),
    Grace("grace"),
    Cancelling("cancelling"),
    Lapsed("lapsed"),
    None("none"),
    Paused("paused"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<MembershipState>("MembershipState", entries, Unknown)
}

@Serializable(with = SubscriptionStatus.Codec::class)
enum class SubscriptionStatus(override val key: String) : WireKey {
    Pending("pending"),
    Active("active"),
    OnHold("on_hold"),
    Paused("paused"),
    Cancelled("cancelled"),
    Failed("failed"),
    Expired("expired"),
    PastDue("past_due"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<SubscriptionStatus>("SubscriptionStatus", entries, Unknown)
}

@Serializable(with = PlanKey.Codec::class)
enum class PlanKey(override val key: String) : WireKey {
    Monthly("monthly"),
    Yearly("yearly"),
    Lifetime("lifetime"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<PlanKey>("PlanKey", entries, Unknown)
}

/** What the server says the account may do. Never decide this from anything else. */
@Serializable
data class Entitlement(
    val state: MembershipState = MembershipState.Unknown,
    val member: Boolean = false,
    /** True when member features work now. */
    val entitled: Boolean = false,
    /** True when member features show the paywall. */
    val paywall: Boolean = true,
    val planKey: PlanKey? = null,
    /** `month`, `year` or null. */
    val interval: String? = null,
    val priceCents: Int? = null,
    val status: SubscriptionStatus? = null,
    val currentPeriodEnd: String? = null,
    val cancelAtPeriodEnd: Boolean = false,
    val trial: TrialState = TrialState(),
    val paymentIssue: PaymentIssue? = null,
    val hasBillingPortal: Boolean = false,
    /** The store that manages this membership. Null: our own web billing, or no membership. */
    val managedBy: String? = null,
)

@Serializable
data class TrialState(
    val active: Boolean = false,
    val used: Boolean = false,
    val endsAt: String? = null,
    val daysLeft: Int? = null,
    val eligible: Boolean = false,
)

@Serializable
data class PaymentIssue(
    val state: PaymentIssueState = PaymentIssueState.Banner,
    val accessEndsAt: String? = null,
    val accessEndsAtLabel: String? = null,
)

@Serializable(with = PaymentIssueState.Codec::class)
enum class PaymentIssueState(override val key: String) : WireKey {
    Banner("banner"),
    LastDay("last_day"),
    Expired("expired"),
    ;

    internal object Codec : WireEnumSerializer<PaymentIssueState>("PaymentIssueState", entries, Banner)
}

@Serializable(with = AccountProvider.Codec::class)
enum class AccountProvider(override val key: String) : WireKey {
    ChessCom("chesscom"),
    Lichess("lichess"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<AccountProvider>("AccountProvider", entries, Unknown)
}

/** A linked Chess.com or Lichess account. */
@Serializable
data class MeAccount(
    val provider: AccountProvider = AccountProvider.Unknown,
    val username: String = "",
    val status: AccountStatus = AccountStatus.Unknown,
    val lastSyncAt: String? = null,
)

@Serializable(with = AccountStatus.Codec::class)
enum class AccountStatus(override val key: String) : WireKey {
    Linked("linked"),
    WaitingForMembership("waiting_for_membership"),
    Queued("queued"),
    Syncing("syncing"),
    RateLimited("rate_limited"),
    Error("error"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<AccountStatus>("AccountStatus", entries, Unknown)
}

/** The import that runs now, or the last one. */
@Serializable
data class MeImport(
    val ref: String,
    val provider: AccountProvider = AccountProvider.Unknown,
    val status: ImportStatus = ImportStatus.Unknown,
    /** `reading`, `saving` or null. */
    val phase: String? = null,
    val imported: Int = 0,
    val total: Int? = null,
)

@Serializable(with = ImportStatus.Codec::class)
enum class ImportStatus(override val key: String) : WireKey {
    WaitingForMembership("waiting_for_membership"),
    Queued("queued"),
    Running("running"),
    Done("done"),
    Failed("failed"),
    Cancelled("cancelled"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ImportStatus>("ImportStatus", entries, Unknown)
}

/** Counts for the shell: the due number on Home and, with [weaknessReady], the dot on the Train tab. */
@Serializable
data class Badges(
    val bankDue: Int = 0,
    val trainDot: Boolean = false,
    val weaknessReady: Boolean = false,
)

@Serializable
data class OnboardingView(
    /** One of the step names of `OnboardingStep`; text, so a new step does not break an old app. */
    val step: String = "welcome",
    val done: Boolean = false,
    val ratingBand: String? = null,
    val ratingBandSource: String? = null,
    val initialRating: Int? = null,
    val goals: List<String> = emptyList(),
    /** 5, 10 or 20. */
    val dailyMinutes: Int? = null,
    val onboardedAt: String? = null,
)
