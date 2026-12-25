package tech.playchess.replaychess.feature.auth.onboarding

import tech.playchess.replaychess.core.data.model.AccountLookup
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.ImportOverview
import tech.playchess.replaychess.core.data.model.MeAccount
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.ProviderGame
import tech.playchess.replaychess.core.data.purchase.PurchaseState
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.StoreOffer
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.route.OnboardingStep
import java.time.Instant
import java.time.ZoneId

internal enum class OnboardingWork { Saving, Skipping, LookingUp, Lichess, Linking, Unlinking }

/** What the search for a Chess.com name found. */
internal sealed interface Lookup {
    data class Found(val account: AccountLookup) : Lookup

    data class NotFound(val name: String) : Lookup

    /** Chess.com wants us to wait; [OnboardingState.secondsLeft] counts down. */
    data object Limited : Lookup

    data object LinkedElsewhere : Lookup

    /** One sentence, and nothing else to do. */
    data class Problem(val message: String) : Lookup
}

/** "Is this you?" */
internal data class Candidate(
    val provider: AccountProvider,
    val account: AccountLookup? = null,
    val recent: Recent = Recent.Loading,
    val problem: String? = null,
    val isLinkedElsewhere: Boolean = false,
) {
    sealed interface Recent {
        data object Loading : Recent

        data class Games(val games: List<ProviderGame>) : Recent

        data object Unavailable : Recent
    }
}

internal enum class Waiting {
    /** Somebody has to agree first. */
    Approval,

    /** Paid, and the server has not said yes yet. */
    Server,
}

internal data class OnboardingState(
    val step: OnboardingStep,
    val me: MeData? = null,
    val purchases: PurchaseState = PurchaseState(),
    val work: OnboardingWork? = null,
    // Accounts
    val lookup: Lookup? = null,
    /** The name that [lookup] is about: another one in the field makes it old. */
    val lookedUp: String = "",
    val lichessProblem: String? = null,
    val candidate: Candidate? = null,
    /** "Not Me": the field is empty and takes the cursor. */
    val asksForName: Boolean = false,
    /** Until the limit of [lookup] or [candidate] ends. */
    val secondsLeft: Int = 0,
    // Level, goals, plan
    val band: RatingBand? = null,
    val suggestion: BandSuggestion? = null,
    val goals: Set<Goal> = Goal.first,
    val minutes: Int = 10,
    val plan: StorePlan = StorePlan.Monthly,
    val planProblem: String? = null,
    val waiting: Waiting? = null,
    // After the plan
    val imports: ImportOverview? = null,
    val importSecondsLeft: Double? = null,
    val isRetryingImport: Boolean = false,
    /** The server knows that the set-up is done, or could not be asked: the person may go on. */
    val canLeave: Boolean = false,
    /** One sentence that floats above the screen, once. */
    val notice: String? = null,
) {
    /** While the server is asked about a payment, the plan step is the "activating" step. */
    val shown: OnboardingStep
        get() = if (step == OnboardingStep.Plan && purchases.activity == StoreActivity.Activating) OnboardingStep.Activating else step

    val isBusy: Boolean get() = work != null || purchases.activity != StoreActivity.None
    val isMember: Boolean get() = me?.entitlement?.entitled == true
    val name: String get() = me?.let(OnboardingRules::displayName) ?: "there"
    val linked: List<MeAccount> get() = me?.accounts.orEmpty().filter { it.provider != AccountProvider.Unknown }

    fun linked(provider: AccountProvider): MeAccount? = linked.firstOrNull { it.provider == provider }

    /** The free days that this Google account gets, if any (ruling R29). */
    val trialDays: Int? get() = purchases.products.firstNotNullOfOrNull { it.trialDays }

    fun offer(now: Instant, zone: ZoneId): StoreOffer? = purchases.product(plan)?.let { StoreOffer.of(it, now, zone) }

    /** The rating that the puzzles start from. */
    val startRating: Int? get() = band?.let { if (it == suggestion?.band) suggestion.initialRating else it.midpoint }

    val importCard: ImportCard
        get() = ImportCard.of(
            imports,
            linked.map { it.provider },
            isMember,
            isTrial = me?.entitlement?.trial?.active == true || trialDays != null,
            place = if (step == OnboardingStep.Done) ImportCard.Place.Done else ImportCard.Place.Activating,
            secondsLeft = importSecondsLeft,
        )

    /** Null where the screen has no way back. */
    val previous: OnboardingStep?
        get() = when (step) {
            OnboardingStep.Welcome, OnboardingStep.Done -> null
            OnboardingStep.Link -> OnboardingStep.Welcome
            OnboardingStep.Confirm, OnboardingStep.Level -> OnboardingStep.Link
            OnboardingStep.Goals -> OnboardingStep.Level
            OnboardingStep.Plan -> OnboardingStep.Goals
            // Not to the plans: something is bought already.
            OnboardingStep.Activating -> if (waiting == null) null else OnboardingStep.Goals
        }
}
