package tech.playchess.replaychess.feature.membership

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.CancelFeedback
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Membership
import tech.playchess.replaychess.core.data.model.MembershipActions
import tech.playchess.replaychess.core.data.model.MembershipViewState
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.PurchaseState
import tech.playchess.replaychess.core.data.purchase.StoreOffer
import tech.playchess.replaychess.core.data.purchase.StoreOffers
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.purchase.StoreProduct
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.feature.membership.manage.Leaving
import tech.playchess.replaychess.feature.membership.manage.LeavingContent
import tech.playchess.replaychess.feature.membership.manage.MembershipContent
import tech.playchess.replaychess.feature.membership.manage.MembershipState
import tech.playchess.replaychess.feature.membership.manage.MembershipViewModel
import tech.playchess.replaychess.feature.membership.paywall.PaywallContent
import tech.playchess.replaychess.feature.membership.paywall.PaywallNotice
import tech.playchess.replaychess.feature.membership.paywall.PaywallPage
import tech.playchess.replaychess.feature.membership.paywall.PaywallState
import tech.playchess.replaychess.feature.membership.paywall.PaywallViewModel
import java.time.Instant
import java.time.ZoneId

/** The moment of the fixtures. */
private val NOW = Instant.parse("2026-12-24T18:30:00Z")

private val sold = PurchaseState(isOpen = true, offers = StoreOffers.Ready(FixtureStore.PRODUCTS))
private val closed = PurchaseState(isOpen = false)

private object Models {
    private val api = FakeApi()
    private val session = FakeSession(fixtureOf<MeData>("trial", "GET_api_me"))
    private val clock = FakeClock(NOW.toEpochMilli())
    private val center = PurchaseCenter(false, FixtureStore(), api, session, FakeAnalytics(), CoroutineScope(Dispatchers.Main))
    private val haptics = object : Haptics {
        override fun perform(cue: HapticCue) = Unit
    }

    val membership get() = MembershipViewModel(api, session, center, clock)
    val paywall get() = PaywallViewModel(PaywallReason.Required, null, session, center, clock, haptics)
}

@Composable
private fun Shown(state: MembershipState) = MembershipContent(state, Models.membership) {}

private fun membership(scenario: String, store: PurchaseState = sold): @Composable () -> Unit = {
    Shown(MembershipState(fixtureOf(scenario, "GET_api_billing_membership"), me = fixtureOf(scenario, "GET_api_me"), purchases = store))
}

private fun leaving(leaving: Leaving): @Composable () -> Unit = {
    Column(Modifier.verticalScroll(rememberScrollState()).padding(RcSpacing.sheetPadding)) { LeavingContent(leaving, Models.membership) }
}

private fun offer(plan: StorePlan, products: List<StoreProduct> = FixtureStore.PRODUCTS) =
    StoreOffer.of(products.first { it.plan == plan }, NOW, ZoneId.of("UTC"))

private fun paywall(state: PaywallState): @Composable () -> Unit = { PaywallContent(state, Models.paywall) {} }

private val offers = PaywallState(
    PaywallReason.TrialAvailable,
    notice = PaywallNotice("Coaching needs a membership.", RcBannerTone.Info),
    purchases = sold,
    offer = offer(StorePlan.Monthly),
)

private val used = FixtureStore.PRODUCTS.map { it.copy(trialDays = null) }
private val web = fixtureOf<Membership>("member-default", "GET_api_billing_membership")
private val trial = fixtureOf<Membership>("trial", "GET_api_billing_membership")

internal val membershipLooks: Map<String, @Composable () -> Unit> = mapOf(
    "membership-active" to membership("member-default"),
    "membership-trial" to membership("trial"),
    "membership-free" to membership("new-user"),
    "membership-free-closed" to membership("new-user", closed),
    "membership-ended" to membership("lapsed"),
    "membership-paused" to membership("paused"),
    "membership-problem" to membership("payment-problem"),
    "membership-play" to membership("store-member-android"),
    "membership-appstore" to membership("store-member-ios"),
    "membership-lifetime" to { Shown(MembershipState(web.copy(state = MembershipViewState.Lifetime, actions = MembershipActions()), purchases = sold)) },
    "membership-unsent" to {
        Shown(MembershipState(fixtureOf("new-user", "GET_api_billing_membership"), purchases = sold.copy(hasUnsentPurchase = true)))
    },
    "membership-waiting" to {
        Shown(MembershipState(fixtureOf("new-user", "GET_api_billing_membership"), purchases = sold.copy(isWaitingForApproval = true)))
    },
    "membership-loading" to { Shown(MembershipState()) },
    "membership-failed" to { Shown(MembershipState(failure = "Check your connection and try again. Your plan is not affected.")) },
    "cancel-trial" to leaving(Leaving(trial)),
    "cancel-offer" to leaving(Leaving(web.copy(actions = web.actions.copy(pause = true)))),
    "cancel-reason" to leaving(
        Leaving(web, Leaving.Page.Reason, CancelFeedback.Unused, problem = "Couldn’t reach the server. You are still a member and nothing changed."),
    ),
    "cancel-done" to leaving(Leaving(web, Leaving.Page.Done)),
    "cancel-paused" to leaving(Leaving(web, Leaving.Page.Paused)),
    "paywall-trial" to paywall(offers),
    "paywall-yearly" to paywall(offers.copy(plan = StorePlan.Yearly, offer = offer(StorePlan.Yearly))),
    "paywall-lifetime" to paywall(offers.copy(plan = StorePlan.Lifetime, offer = offer(StorePlan.Lifetime))),
    "paywall-ended" to paywall(
        offers.copy(
            reason = PaywallReason.Expired,
            notice = PaywallNotice("Your membership ended on 19 Dec 2026. Renew to pick up where you left off.", RcBannerTone.Info),
            offer = offer(StorePlan.Monthly, used),
        ),
    ),
    "paywall-unsent" to paywall(
        offers.copy(notice = PaywallNotice(PurchaseAnswer.NotActivated.message.orEmpty(), RcBannerTone.Warn, PaywallNotice.Help.CheckAgain)),
    ),
    "paywall-waiting" to paywall(
        offers.copy(
            purchases = sold.copy(isWaitingForApproval = true),
            notice = PaywallNotice(PurchaseAnswer.WaitingForApproval.message.orEmpty(), RcBannerTone.Warn),
        ),
    ),
    "paywall-member" to paywall(
        offers.copy(
            page = PaywallPage.Elsewhere,
            notice = PaywallNotice("You have a membership already. Everything below is yours.", RcBannerTone.Info, PaywallNotice.Help.OpenMembership),
        ),
    ),
    "paywall-loading" to paywall(offers.copy(purchases = PurchaseState(isOpen = true, offers = StoreOffers.Loading), offer = null)),
    "paywall-unavailable" to paywall(offers.copy(purchases = PurchaseState(isOpen = true, offers = StoreOffers.Unavailable), offer = null)),
    "paywall-closed" to paywall(offers.copy(page = PaywallPage.Closed, purchases = closed, offer = null)),
    "paywall-paused" to paywall(
        offers.copy(
            page = PaywallPage.Elsewhere,
            notice = PaywallNotice(
                "Your membership is paused. Resume it and everything is back at once.", RcBannerTone.Info, PaywallNotice.Help.OpenMembership,
            ),
        ),
    ),
    "paywall-welcome" to paywall(offers.copy(page = PaywallPage.Welcome, notice = null)),
    "paywall-beside" to paywall(
        offers.copy(
            page = PaywallPage.Welcome,
            notice = PaywallNotice(PurchaseAnswer.BesideWeb.message.orEmpty(), RcBannerTone.Warn, PaywallNotice.Help.OpenMembership),
        ),
    ),
)
