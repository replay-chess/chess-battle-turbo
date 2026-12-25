package tech.playchess.replaychess.feature.membership.manage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.MembershipBenefits
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.playSubscriptionPage
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ContactTopic
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcFeature
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.membership.BesideArt

/** The plan, who bills it, and what can be done about it (PR14). */
@Composable
internal fun MembershipScreen(model: MembershipViewModel = hiltViewModel()) {
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    RcTopBarContent("Membership")
    LaunchedEffect(state.notice) {
        val notice = state.notice ?: return@LaunchedEffect
        overlays.toast(RcToast(notice.text, if (notice.isGood) RcToastKind.Success else RcToastKind.Error))
        model.noticeShown()
    }
    // Set when the page of Google Play opens: the subscription can be another one when the person comes back.
    var isAway by rememberSaveable { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        if (isAway) {
            isAway = false
            model.cameBack()
        }
        onPauseOrDispose { }
    }
    RcPullToRefresh(model::refresh, Modifier.fillMaxSize(), enabled = state.view != null) {
        MembershipContent(state, model, onLeaveForStore = { isAway = true })
    }
    LeavingSheet(state, model)
}

@Composable
internal fun MembershipContent(state: MembershipState, model: MembershipViewModel, onLeaveForStore: () -> Unit) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding()
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s16),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Column(Modifier.widthIn(max = RcSize.readableMaxWidth).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) {
        val view = state.view
        when {
            view != null -> Shown(state, MembershipCopy.of(view, model.days, state.purchases.isOpen, state.purchases.products), model, onLeaveForStore)
            state.failure != null -> RcLoadFailure(
                "Couldn’t Load Your Membership", state.failure, Modifier.fillMaxWidth().testTag("membership-failed"), onRetry = model::load,
            )
            else -> RcSkeletonRegion(label = "Loading your membership") {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) {
                    RcSkeleton(Modifier.fillMaxWidth().height(210.dp))
                    RcSkeleton(Modifier.fillMaxWidth().height(170.dp))
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.Shown(state: MembershipState, copy: MembershipCopy, model: MembershipViewModel, onLeaveForStore: () -> Unit) {
    if (state.purchases.hasUnsentPurchase) {
        RcNote(
            "Your payment went through. We’re activating your membership.",
            tone = RcBannerTone.Warn,
            action = {
                RcButton(
                    "Check Again",
                    model::checkAgain,
                    variant = RcButtonVariant.Text,
                    loading = state.purchases.activity == StoreActivity.Activating,
                )
            },
        )
    } else if (state.purchases.isWaitingForApproval) {
        RcNote(PurchaseAnswer.WaitingForApproval.message.orEmpty(), tone = RcBannerTone.Warn)
    }
    PlanCard(state, copy, model, onLeaveForStore)
    RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
        RcOverline(if (copy.isMember) "Included in your membership" else "A membership includes")
        MembershipBenefits.short.forEach { RcFeature(it) }
    }
    if (state.purchases.isOpen) StoreRows(state, model)
    state.me?.user?.email?.let { RcText("Signed in as $it", RcTextRole.Caption, color = RcTheme.colors.textSoft) }
}

@Composable
private fun PlanCard(state: MembershipState, copy: MembershipCopy, model: MembershipViewModel, onLeaveForStore: () -> Unit) {
    val colors = RcTheme.colors
    RcCard(Modifier.fillMaxWidth().testTag("membership-plan"), gap = RcSpacing.s12) {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            RcOverline("Your plan", heading = false)
            RcTag(copy.tag, tone = copy.tone)
        }
        BesideArt(copy.art, gap = RcSpacing.s6) {
            RcText(copy.title, RcTextRole.OnboardingTitle, Modifier.semantics { heading() }.testTag("membership-title"), color = colors.text)
            copy.line?.let { RcText(it, RcTextRole.Body, color = colors.text) }
            copy.note?.let { RcText(it, RcTextRole.Ui, color = colors.textSoft) }
        }
        copy.strip?.let { strip ->
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcProgressBar(strip.day.toFloat() / strip.of.coerceAtLeast(1), "Day ${strip.day} of ${strip.of}")
                Box(Modifier.clearAndSetSemantics {}) { RcOverline(strip.text, heading = false) }
            }
        }
        copy.problem?.let { RcNote(it, Modifier.testTag("membership-problem"), tone = RcBannerTone.Bad) }
        Buttons(state, copy, model, onLeaveForStore)
        copy.biller?.let { RcText(it, RcTextRole.Caption, color = colors.textSoft) }
    }
}

@Composable
private fun Buttons(state: MembershipState, copy: MembershipCopy, model: MembershipViewModel, onLeaveForStore: () -> Unit) {
    // Nobody pays twice while the first payment is still on its way to the server.
    val hasPurchase = state.purchases.hasUnsentPurchase || state.purchases.isWaitingForApproval
    val main = copy.main?.takeUnless { hasPurchase && (it == MembershipAction.SeePlans || it == MembershipAction.Renew) }
    if (main == null && copy.other == null) return
    val navigator = LocalNavigator.current
    val applicationId = LocalContext.current.packageName
    val tap: (MembershipAction) -> Unit = { action ->
        when (action) {
            MembershipAction.SeePlans -> navigator.showPaywall(state.me?.entitlement?.paywallReason ?: PaywallReason.TrialAvailable)
            MembershipAction.Renew -> navigator.showPaywall(state.me?.entitlement?.paywallReason ?: PaywallReason.Expired)
            MembershipAction.ManageInStore -> {
                onLeaveForStore()
                navigator.openSystemURL(playSubscriptionPage(applicationId, state.view?.plan?.key))
            }
            MembershipAction.Support -> navigator.push(AppRoute.Contact(ContactTopic.Billing))
            MembershipAction.Cancel, MembershipAction.CancelTrial -> model.startLeaving()
            else -> model.run(action)
        }
    }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        if (main != null) {
            RcButton(
                main.title,
                { tap(main) },
                Modifier.testTag("membership-main"),
                if (main == MembershipAction.Support) RcButtonVariant.Secondary else RcButtonVariant.Primary,
                trailingIcon = RcIcon.ExternalLink.takeIf { main == MembershipAction.ManageInStore },
                enabled = state.running == null || state.running == main,
                loading = state.running == main,
            )
        }
        copy.other?.let { other ->
            RcButton(other.title, { tap(other) }, Modifier.testTag("membership-other"), RcButtonVariant.Text, enabled = state.running == null)
        }
    }
}

@Composable
private fun StoreRows(state: MembershipState, model: MembershipViewModel) {
    val navigator = LocalNavigator.current
    val isRestoring = state.purchases.activity == StoreActivity.Restoring
    val isFromStore = state.view?.managedBy == MembershipManager.GooglePlay
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("Google Play")
        RcCard(Modifier.fillMaxWidth(), padding = 0.dp) {
            RcSettingsRow(
                "Restore Purchases",
                model::restore,
                Modifier.testTag("membership-restore"),
                icon = RcIcon.Retry,
                value = "Restoring…".takeIf { isRestoring },
                chevron = false,
                enabled = state.purchases.activity == StoreActivity.None,
            )
            if (isFromStore) {
                RcSettingsRow(
                    "Request a Refund",
                    { navigator.openSystemURL(REFUND_PAGE) },
                    icon = RcIcon.Help,
                    note = "Google Play decides about refunds",
                )
            }
            RcSettingsRow("Terms", { navigator.push(AppRoute.Legal(LegalDocument.Terms)) }, icon = RcIcon.Info)
            RcSettingsRow("Privacy", { navigator.push(AppRoute.Legal(LegalDocument.Privacy)) }, icon = RcIcon.Security, last = true)
        }
    }
}

private const val REFUND_PAGE = "https://support.google.com/googleplay/answer/2479637"

/** Only where there is no membership: a member looks for dates here. */
private val MembershipCopy.art: RcArt?
    get() = when (main) {
        MembershipAction.Renew -> RcArt.MembershipEnded
        MembershipAction.SeePlans -> RcArt.Membership
        else -> null
    }
