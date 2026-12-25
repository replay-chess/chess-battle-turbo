package tech.playchess.replaychess.feature.auth.onboarding

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.MembershipBenefits
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.StoreOffer
import tech.playchess.replaychess.core.data.purchase.StoreOffers
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.title
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ContactTopic
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcFeature
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingTitle
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPlanCard
import tech.playchess.replaychess.core.designsystem.component.RcPlanTable
import tech.playchess.replaychess.core.designsystem.component.RcPlanToggle
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcRouteProgress
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.signin.PairOfButtons

// Plan (ON6)

@Composable
internal fun PlanStep(state: OnboardingState, model: OnboardingViewModel) {
    val activity = LocalActivity.current
    val offer = state.offer(model.time, model.zone)
    val days = state.trialDays
    val isOpen = state.purchases.isOpen
    val isBuying = state.purchases.activity is StoreActivity.Buying
    Step(
        OnboardingStep.Plan,
        state,
        model,
        footer = {
            when {
                !isOpen -> NextButton("Go to Home", model::declinePlan)
                else -> {
                    if (offer != null) {
                        RcButton(
                            offer.button,
                            { activity?.let(model::buy) },
                            Modifier.fillMaxWidth().testTag("plan-buy"),
                            size = RcButtonSize.Large,
                            enabled = !state.isBusy || isBuying,
                            loading = isBuying,
                            loadingLabel = "Opening Google Play…",
                        )
                        RcText(offer.short, RcTextRole.Caption, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
                    }
                    RcButton("Not Now", model::declinePlan, Modifier.testTag("plan-notnow"), RcButtonVariant.Text, enabled = !state.isBusy)
                }
            }
        },
    ) {
        StepTitle(
            when {
                !isOpen -> "What coaching adds."
                days != null -> "Start your $days-day free trial."
                else -> "Start your membership."
            },
            body = when {
                !isOpen -> "You can play the bots and look around without a membership. This is what it adds."
                days != null -> "Nothing is charged today. You can cancel any time in Google Play."
                state.purchases.products.isEmpty() -> "Google Play takes the payment. You can cancel there at any time."
                else -> "Billing starts today. You can cancel any time in Google Play."
            },
            art = RcArt.OnbPlan,
        )
        state.planProblem?.let {
            RcNote(it, Modifier.testTag("plan-problem").semantics { liveRegion = LiveRegionMode.Polite }, tone = RcBannerTone.Bad)
        }
        when {
            !isOpen -> Benefits()
            state.purchases.offers == StoreOffers.Loading -> RcSkeletonRegion(label = "Loading the plans") {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                    RcSkeleton(Modifier.width(200.dp).height(RcSize.button))
                    RcSkeleton(Modifier.fillMaxWidth().height(250.dp))
                }
            }
            state.purchases.offers == StoreOffers.Unavailable -> {
                RcNote(
                    "Couldn’t load the plans from Google Play.",
                    Modifier.testTag("plan-unavailable"),
                    tone = RcBannerTone.Warn,
                    action = { RcButton("Try Again", model::loadOffers, variant = RcButtonVariant.Text) },
                )
                Benefits()
            }
            else -> Offers(state, offer, model)
        }
        RcPlanTable(
            listOf(
                "Today" to if (state.linked.isEmpty()) "Games analysed as you play" else "Recent games analysed",
                "Tomorrow" to "First puzzles from your mistakes",
                "Week 1" to "Weakness Profile ready",
            ),
        )
        if (isOpen) PurchaseLinks(state, model)
    }
}

@Composable
private fun Offers(state: OnboardingState, offer: StoreOffer?, model: OnboardingViewModel) {
    val products = state.purchases.products
    val plans = listOf(StorePlan.Monthly, StorePlan.Yearly).filter { state.purchases.product(it) != null }
    if (plans.size > 1) {
        RcPlanToggle(
            plans.map { RcOption(it, it.title, detail = if (it == StorePlan.Yearly) StoreOffer.saving(products) else null, enabled = !state.isBusy) },
            state.plan,
            model::pick,
        )
    }
    if (offer != null) {
        RcPlanCard("Coaching", offer.price, offer.period, MembershipBenefits.short, note = offer.note) {
            RcText(offer.terms, RcTextRole.Caption, color = RcTheme.colors.textSoft)
        }
    }
}

@Composable
private fun Benefits() = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
    RcOverline("Coaching")
    MembershipBenefits.short.forEach { RcFeature(it) }
}

/** Restore, and the pages that belong to a purchase. */
@Composable
private fun PurchaseLinks(state: OnboardingState, model: OnboardingViewModel) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    val navigator = LocalNavigator.current
    val isRestoring = state.purchases.activity == StoreActivity.Restoring
    RcButton(
        "Restore Purchases",
        model::restore,
        Modifier.testTag("plan-restore"),
        RcButtonVariant.Text,
        enabled = !state.isBusy || isRestoring,
        loading = isRestoring,
        loadingLabel = "Restoring…",
    )
    RcButton("Terms", { navigator.present(AppRoute.Legal(LegalDocument.Terms)) }, variant = RcButtonVariant.Text)
    RcButton("Privacy", { navigator.present(AppRoute.Legal(LegalDocument.Privacy)) }, variant = RcButtonVariant.Text)
}

// Activating (ON7)

@Composable
internal fun ActivatingStep(state: OnboardingState, model: OnboardingViewModel) {
    val navigator = LocalNavigator.current
    val waiting = state.waiting
    val isChecking = state.purchases.activity == StoreActivity.Activating
    Step(
        OnboardingStep.Activating,
        state,
        model,
        footer = {
            when (waiting) {
                Waiting.Approval -> NextButton("Go to Home", model::declinePlan)
                Waiting.Server -> {
                    NextButton(
                        "Check Again", model::checkAgain, loading = isChecking, loadingLabel = "Checking…", icon = RcIcon.Retry, trailingIcon = null,
                    )
                    PairOfButtons(
                        first = {
                            RcButton(
                                "Contact Support",
                                { navigator.push(AppRoute.Contact(ContactTopic.Billing)) },
                                it,
                                RcButtonVariant.Secondary,
                                RcButtonSize.Large,
                            )
                        },
                        second = { RcButton("Continue Without", model::declinePlan, it, RcButtonVariant.Secondary, RcButtonSize.Large) },
                    )
                }
                null -> RcText("Keep the app open for a moment.", RcTextRole.Caption, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
            }
        },
        art = RcArt.OnbImporting,
    ) {
        if (waiting == null) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                RcSpinner()
                RcOverline("Confirming your purchase", heading = false)
            }
        } else {
            RcTag(
                if (waiting == Waiting.Approval) "Waiting for Approval" else "Still Waiting",
                tone = RcTone.Warn,
                style = RcTagStyle.Tint,
                icon = RcIcon.TimeLeft,
            )
        }
        RcOnboardingTitle(
            when (waiting) {
                Waiting.Approval -> "Your payment is still pending."
                Waiting.Server -> "This is taking longer than usual."
                null -> "Activating your membership…"
            },
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            body = when (waiting) {
                Waiting.Approval ->
                    "Google Play is waiting for the payment or for somebody to approve it. Your membership starts by itself after that. " +
                        "You can use the app until then."
                Waiting.Server ->
                    "Your payment went through and is safe with Google Play. We keep asking in the background; your membership starts as " +
                        "soon as our server answers."
                null -> "This usually takes a few seconds."
            },
        )
        if (state.linked.isNotEmpty()) ImportCardView(state.importCard, isRetrying = false) { }
    }
}

// Done (ON8)

@Composable
internal fun DoneStep(state: OnboardingState, model: OnboardingViewModel) {
    val navigator = LocalNavigator.current
    val trial = state.me?.entitlement?.trial?.takeIf { it.active }
    val sites = state.linked.map { it.provider.siteName }.sorted().joinToString(" and ")
    Step(
        OnboardingStep.Done,
        state,
        model,
        footer = {
            NextButton("Go to Home", { model.leave(navigator) }, loading = !state.canLeave, loadingLabel = "Almost there…")
            if (state.isMember) {
                RcButton(
                    "Play First Legend Position",
                    { model.leave(navigator, AppRoute.LegendGame("kasparov-topalov-1999", LegendEntry.Onboarding)) },
                    Modifier.fillMaxWidth().testTag("done-legend"),
                    RcButtonVariant.Secondary,
                    RcButtonSize.Large,
                    enabled = state.canLeave,
                )
            }
        },
        board = StepBoard.legend("Wijk aan Zee · 1999 · White to move"),
        art = RcArt.OnbDone,
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcTag("Setup Complete", tone = RcTone.Good, style = RcTagStyle.Tint, icon = RcIcon.Selected)
            if (trial != null) {
                RcTag(trial.daysLeft?.let { "Trial · ${days(it)} left" } ?: "Trial", tone = RcTone.Warn, style = RcTagStyle.Tint)
            }
        }
        RcOnboardingTitle(
            "You’re set.",
            body = if (sites.isEmpty()) {
                "Your first review and puzzle set land on Home after your first game here. Warm up with a classic position."
            } else {
                "The coach is analysing your $sites games now. Your first review and puzzle set land on Home. Warm up with a classic " +
                    "position while you wait."
            },
        )
        if (state.linked.isNotEmpty()) {
            ImportCardView(state.importCard, state.isRetryingImport, model::retryImport)
        } else {
            RcText("Link Chess.com or Lichess any time in Settings · Connected accounts.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
        }
    }
}

@Composable
internal fun ImportCardView(card: ImportCard, isRetrying: Boolean, onRetry: (String) -> Unit) {
    val colors = RcTheme.colors
    RcCard(Modifier.fillMaxWidth().testTag("import-card"), gap = RcSpacing.s8) {
        FlowRow(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
            horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            RcText(card.title, RcTextRole.Overline, Modifier.padding(end = RcSpacing.s12), color = if (card.isBad) colors.bad else colors.textSoft)
            card.count?.let { RcText(it, RcTextRole.Move, color = colors.text) }
        }
        when (val bar = card.bar) {
            ImportCard.Bar.Open -> RcRouteProgress(Modifier.fillMaxWidth())
            is ImportCard.Bar.Share -> RcProgressBar(bar.part, "Games imported")
            null -> Unit
        }
        RcText(card.hint, RcTextRole.Ui, color = colors.textSoft)
        card.retry?.let { ref ->
            RcButton(
                "Retry Import",
                { onRetry(ref) },
                variant = RcButtonVariant.Secondary,
                size = RcButtonSize.Small,
                loading = isRetrying,
                loadingLabel = "Retrying…",
            )
        }
    }
}
