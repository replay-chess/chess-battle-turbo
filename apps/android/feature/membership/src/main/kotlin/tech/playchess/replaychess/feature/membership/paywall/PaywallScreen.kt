package tech.playchess.replaychess.feature.membership.paywall

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.MembershipBenefits
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.StoreOffer
import tech.playchess.replaychess.core.data.purchase.StoreOffers
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.playSubscriptionPage
import tech.playchess.replaychess.core.data.purchase.title
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcFeature
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPlanCard
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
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
import tech.playchess.replaychess.feature.membership.BesideArt
import tech.playchess.replaychess.feature.membership.LARGE_TEXT

@Composable
internal fun PaywallScreen(reason: PaywallReason, returnTo: String?) {
    val model = hiltViewModel<PaywallViewModel, PaywallViewModel.Factory> { it.create(reason, returnTo) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val applicationId = LocalContext.current.packageName
    var isAway by rememberSaveable { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        if (isAway) {
            isAway = false
            model.cameBack()
        }
        onPauseOrDispose { }
    }
    PaywallContent(state, model) {
        isAway = true
        navigator.openSystemURL(playSubscriptionPage(applicationId, state.entitlement?.planKey))
    }
}

/** What a membership is, what it costs in this person's Google Play, and the button. */
@Composable
internal fun PaywallContent(state: PaywallState, model: PaywallViewModel, openStore: () -> Unit) = Column(
    Modifier.fillMaxSize().statusBarsPadding().semantics { paneTitle = "Membership" },
) {
    Header()
    val scroll = rememberScrollState()
    LaunchedEffect(state.page) { scroll.scrollTo(0) }
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s16),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = RcSize.readableMaxWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            if (state.page == PaywallPage.Welcome) Welcome(state, model, openStore) else Sale(state, model, openStore)
        }
        // The bar with the buttons keeps clear of the system's bar. Without it the page does.
        if (!state.hasButton) Spacer(Modifier.navigationBarsPadding())
    }
    Footer(state, model, openStore)
}

/** The way out is always there. */
@Composable
private fun Header() {
    val navigator = LocalNavigator.current
    Box(Modifier.fillMaxWidth().heightIn(min = RcSize.topBar).padding(horizontal = RcSpacing.s4)) {
        Box(Modifier.align(Alignment.Center).clearAndSetSemantics {}) { RcOverline("Membership", heading = false) }
        RcIconButton(RcIcon.Close, "Close", Modifier.align(Alignment.CenterEnd).testTag("paywall-close"), onClick = navigator::pop)
    }
}

@Composable
private fun Notice(state: PaywallState, model: PaywallViewModel, openStore: () -> Unit) {
    val notice = state.notice ?: return
    val navigator = LocalNavigator.current
    // Only what the bar at the bottom does not offer.
    val help = notice.help?.takeIf { state.page == PaywallPage.Welcome || state.offer == null && it == PaywallNotice.Help.CheckAgain }
    RcNote(
        notice.text,
        Modifier.testTag("paywall-notice").semantics { liveRegion = LiveRegionMode.Polite },
        tone = notice.tone,
        action = help?.let {
            {
                when (it) {
                    PaywallNotice.Help.CheckAgain -> RcButton(
                        "Check Again",
                        model::checkAgain,
                        variant = RcButtonVariant.Text,
                        loading = state.purchases.activity == StoreActivity.Activating,
                    )
                    PaywallNotice.Help.ManageInStore ->
                        RcButton("Manage Subscription", openStore, variant = RcButtonVariant.Text, trailingIcon = RcIcon.ExternalLink)
                    PaywallNotice.Help.OpenMembership -> RcButton(
                        "Open Membership",
                        {
                            navigator.pop()
                            navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership))
                        },
                        variant = RcButtonVariant.Text,
                    )
                }
            }
        },
    )
}

// Before the purchase

@Composable
private fun ColumnScope.Sale(state: PaywallState, model: PaywallViewModel, openStore: () -> Unit) {
    Notice(state, model, openStore)
    BesideArt(if (state.reason == PaywallReason.Expired) RcArt.MembershipEnded else RcArt.Membership, gap = 0.dp) {
        RcText(
            "Coaching built from your own games.", RcTextRole.OnboardingTitle, Modifier.semantics { heading() }, color = RcTheme.colors.text,
        )
    }
    if (state.hasPurchase) {
        // Nothing to choose any more: the money has gone out, only the server has not answered.
        Benefits()
        HowItWorks()
        Links(state, model)
    } else if (state.page == PaywallPage.Offers) {
        when (state.purchases.offers) {
            StoreOffers.Loading -> RcSkeletonRegion(label = "Loading the plans") {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                    RcSkeleton(Modifier.fillMaxWidth().height(RcSize.button))
                    RcSkeleton(Modifier.fillMaxWidth().height(380.dp))
                }
            }
            is StoreOffers.Ready -> Plans(state, model)
            StoreOffers.Unavailable -> {
                RcNote(
                    "Couldn’t load the plans from Google Play.",
                    Modifier.testTag("paywall-unavailable"),
                    tone = RcBannerTone.Warn,
                    action = { RcButton("Try Again", model::load, variant = RcButtonVariant.Text) },
                )
                Benefits()
            }
        }
        HowItWorks()
        Links(state, model)
    } else {
        Benefits()
        HowItWorks()
    }
}

@Composable
private fun Plans(state: PaywallState, model: PaywallViewModel) {
    val products = state.purchases.products
    if (products.size > 1) {
        RcSegmented(
            products.map {
                RcOption(
                    it.plan,
                    it.plan.title,
                    detail = if (it.plan == StorePlan.Yearly) StoreOffer.saving(products) else null,
                    enabled = !state.isBusy,
                )
            },
            state.plan,
            model::pick,
            "Plan",
            Modifier.testTag("paywall-plans"),
        )
    }
    val offer = state.offer ?: return
    RcPlanCard("Coaching", offer.price, offer.period, emptyList(), note = offer.note) {
        BenefitRows()
        RcText(offer.terms, RcTextRole.Caption, color = RcTheme.colors.textSoft)
        if (offer.plan == StorePlan.Lifetime) {
            RcText(
                "A subscription you already have does not end by itself. Cancel it in Google Play.", RcTextRole.Caption, color = RcTheme.colors.textSoft,
            )
        }
    }
}

@Composable
private fun Benefits() = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s8) {
    RcOverline("Coaching")
    BenefitRows()
}

/** "Coach review · Every game", a line each. At large text the two words stand below each other. */
@Composable
private fun BenefitRows() = Column {
    val isLarge = LocalDensity.current.fontScale >= LARGE_TEXT
    MembershipBenefits.rows.forEachIndexed { i, (name, value) ->
        if (i > 0) RcDivider(color = RcTheme.colors.borderSubtle)
        val row = Modifier.fillMaxWidth().padding(vertical = RcSpacing.s8).semantics(mergeDescendants = true) {}
        if (isLarge) {
            Column(row) {
                RcText(name, RcTextRole.Ui, color = RcTheme.colors.textSoft)
                RcText(value, RcTextRole.UiStrong, color = RcTheme.colors.text)
            }
        } else {
            Row(row, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcText(name, RcTextRole.Ui, Modifier.weight(1f), color = RcTheme.colors.textSoft)
                RcText(value, RcTextRole.UiStrong, color = RcTheme.colors.text)
            }
        }
    }
}

private val Steps = listOf(
    "Link Chess.com or Lichess." to "Your games import on their own.",
    "Analyse every game." to "The coach explains the moments that decided it.",
    "Spot your patterns." to "See the mistakes you make again and again.",
    "Solve your puzzles." to "Daily sets built from those mistakes.",
)

@Composable
private fun HowItWorks() = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
    RcOverline("How it works")
    Steps.forEachIndexed { i, (what, why) ->
        Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            RcText("0${i + 1}", RcTextRole.Rating, Modifier.alignByBaseline().clearAndSetSemantics {}, color = RcTheme.colors.textSoft)
            Column(Modifier.weight(1f).alignByBaseline()) {
                RcText(what, RcTextRole.UiStrong, color = RcTheme.colors.text)
                RcText(why, RcTextRole.Ui, color = RcTheme.colors.textSoft)
            }
        }
    }
}

/** Restore, and the pages that belong to a purchase. */
@Composable
private fun Links(state: PaywallState, model: PaywallViewModel) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    val navigator = LocalNavigator.current
    RcButton(
        "Restore Purchases",
        model::restore,
        Modifier.testTag("paywall-restore"),
        RcButtonVariant.Text,
        enabled = !state.isBusy || state.isRestoring,
        loading = state.isRestoring,
        loadingLabel = "Restoring…",
    )
    RcButton("Terms", { navigator.present(AppRoute.Legal(LegalDocument.Terms)) }, variant = RcButtonVariant.Text)
    RcButton("Privacy", { navigator.present(AppRoute.Legal(LegalDocument.Privacy)) }, variant = RcButtonVariant.Text)
}

// The bar at the bottom

/** Nothing to press while the store has not answered. */
private val PaywallState.hasButton: Boolean get() = page != PaywallPage.Offers || offer != null || hasPurchase

@Composable
private fun Footer(state: PaywallState, model: PaywallViewModel, openStore: () -> Unit) {
    val navigator = LocalNavigator.current
    val activity = LocalActivity.current
    if (!state.hasButton) return
    RcBottomActions(maxWidth = RcSize.readableMaxWidth + RcSpacing.screenMargin * 2) {
        val wide = Modifier.fillMaxWidth()
        when (state.page) {
            PaywallPage.Offers -> if (state.purchases.isWaitingForApproval) {
                RcButton("OK", navigator::pop, wide.testTag("paywall-ok"), size = RcButtonSize.Large)
            } else if (state.hasPurchase) {
                RcButton(
                    "Check Again",
                    model::checkAgain,
                    wide.testTag("paywall-check"),
                    size = RcButtonSize.Large,
                    icon = RcIcon.Retry,
                    loading = state.purchases.activity == StoreActivity.Activating,
                    loadingLabel = "Checking…",
                )
            } else state.offer?.let { offer ->
                RcButton(
                    offer.button,
                    { activity?.let(model::buy) },
                    wide.testTag("paywall-buy"),
                    size = RcButtonSize.Large,
                    enabled = !state.isBusy || state.isBuying,
                    loading = state.isBuying,
                    loadingLabel = if (state.purchases.activity == StoreActivity.Activating) "Activating…" else "Opening Google Play…",
                )
                RcText(offer.short, RcTextRole.Caption, wide, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
            }
            PaywallPage.Closed -> RcButton("OK", navigator::pop, wide.testTag("paywall-ok"), size = RcButtonSize.Large)
            PaywallPage.Elsewhere ->
                if (state.notice?.help == PaywallNotice.Help.ManageInStore) {
                    RcButton(
                        "Manage Subscription", openStore, wide.testTag("paywall-manage"), size = RcButtonSize.Large, trailingIcon = RcIcon.ExternalLink,
                    )
                } else {
                    RcButton(
                        "Open Membership",
                        {
                            navigator.pop()
                            navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership))
                        },
                        wide.testTag("paywall-membership"),
                        size = RcButtonSize.Large,
                        trailingIcon = RcIcon.Forward,
                    )
                }
            PaywallPage.Welcome -> RcButton(
                "Continue", navigator::pop, wide.testTag("paywall-continue"), size = RcButtonSize.Large, trailingIcon = RcIcon.Forward,
            )
        }
    }
}

// After the purchase

@Composable
private fun ColumnScope.Welcome(state: PaywallState, model: PaywallViewModel, openStore: () -> Unit) {
    BesideArt(RcArt.Membership, gap = RcSpacing.s12) {
        RcTag("Active", tone = RcTone.Good, style = RcTagStyle.Tint, icon = RcIcon.Selected)
        RcText(
            if (state.isTrial) "Your free trial has started." else "Your membership is active.",
            RcTextRole.OnboardingTitle,
            Modifier.semantics { heading() }.testTag("paywall-welcome"),
            color = RcTheme.colors.text,
        )
        RcText(
            "Your games are analysed from now on, and your first puzzles come from your own mistakes.",
            RcTextRole.Body,
            color = RcTheme.colors.textSoft,
        )
    }
    Notice(state, model, openStore)
    RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
        RcOverline("Included in your membership")
        MembershipBenefits.short.forEach { RcFeature(it) }
    }
}
