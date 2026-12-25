package tech.playchess.replaychess.feature.membership

import android.app.Activity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.fixture.FixtureStore.Behaviour
import tech.playchess.replaychess.core.data.model.CancelFeedback
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.TrialState
import tech.playchess.replaychess.core.data.model.MembershipViewState
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.feature.membership.manage.Leaving
import tech.playchess.replaychess.feature.membership.manage.MembershipAction
import tech.playchess.replaychess.feature.membership.manage.MembershipViewModel
import tech.playchess.replaychess.feature.membership.manage.Notice
import tech.playchess.replaychess.feature.membership.paywall.PaywallNotice
import tech.playchess.replaychess.feature.membership.paywall.PaywallPage
import tech.playchess.replaychess.feature.membership.paywall.PaywallViewModel

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class MembershipModelsTest {
    private val dispatcher = StandardTestDispatcher()
    private val api = FakeApi()
    private val session = FakeSession(person())
    private val clock = FakeClock(1_798_137_000_000)
    private val cues = mutableListOf<HapticCue>()
    private val activity: Activity = Robolectric.buildActivity(Activity::class.java).get()

    private fun person(entitlement: Entitlement = Entitlement()) = MeData(MeUser("anna", timeZone = "UTC", storeToken = "token-anna"), entitlement)

    @Before
    fun start() {
        Dispatchers.setMain(dispatcher)
        api.on("/api/billing/membership", web("active"))
    }

    @After fun stop() = Dispatchers.resetMain()

    private fun web(state: String, more: String = "") =
        """{"state":"$state","managedBy":"web","periodEnd":"2027-01-12T00:00:00Z","actions":{"cancel":true,"pause":true,"resume":true}$more}"""

    private fun TestScope.center(behaviour: Behaviour, isOpen: Boolean): PurchaseCenter = center(FixtureStore(behaviour, pauseMillis = 0), isOpen)

    private fun TestScope.center(store: FixtureStore, isOpen: Boolean): PurchaseCenter =
        PurchaseCenter(isOpen, store, api, session, FakeAnalytics(), backgroundScope).also {
            it.start(MutableStateFlow(true))
        }

    private fun TestScope.settle() {
        runCurrent()
        advanceTimeBy(50)
        runCurrent()
    }

    // The paywall

    private fun TestScope.paywall(
        reason: PaywallReason = PaywallReason.TrialAvailable,
        behaviour: Behaviour = Behaviour.Buys,
        isOpen: Boolean = true,
        returnTo: String? = null,
    ): PaywallViewModel {
        val haptics = object : Haptics {
            override fun perform(cue: HapticCue) {
                cues += cue
            }
        }
        return PaywallViewModel(reason, returnTo, session, center(behaviour, isOpen), clock, haptics).also { settle() }
    }

    private object NoHaptics : Haptics {
        override fun perform(cue: HapticCue) = Unit
    }

    private val PaywallViewModel.now get() = state.value

    private fun activates() = api.on("/api/billing/iap/google") {
        session.server = person(Entitlement(member = true, entitled = true))
        json("""{"entitlement":{"state":"member","member":true,"entitled":true},"membership":{"state":"trial"},"purchase":{"store":"google_play","result":"applied"}}""")
    }

    @Test
    fun `a trial is bought and starts`() = runTest(dispatcher) {
        activates()
        session.update { person(Entitlement(trial = TrialState(eligible = true))) }
        val model = paywall()
        assertEquals("Coaching needs a membership.", model.now.notice?.text)
        assertEquals("Start 7-Day Free Trial", model.now.offer?.button)
        model.pick(StorePlan.Yearly)
        assertEquals("$50.00", model.now.offer?.price)
        model.buy(activity)
        settle()
        assertEquals(PaywallPage.Welcome, model.now.page)
        assertNull(model.now.notice)
        assertEquals(listOf(HapticCue.Achievement), cues)
    }

    @Test
    fun `every other end of a purchase says what to do`() = runTest(dispatcher) {
        fun of(behaviour: Behaviour): PaywallNotice? {
            val model = paywall(behaviour = behaviour)
            model.buy(activity)
            settle()
            assertEquals(PaywallPage.Offers, model.now.page)
            assertFalse(model.now.isBusy)
            return model.now.notice
        }
        assertEquals("Coaching needs a membership.", of(Behaviour.Cancels)?.text)
        assertEquals(RcBannerTone.Warn, of(Behaviour.Pending)?.tone)
        assertEquals(RcBannerTone.Bad, of(Behaviour.Fails)?.tone)
        // Paid, and our server does not answer.
        api.on("/api/billing/iap/google") { throw noNetwork() }
        val model = paywall()
        model.buy(activity)
        advanceTimeBy(60_000)
        runCurrent()
        assertEquals(PaywallNotice.Help.CheckAgain, model.now.notice?.help)
    }

    @Test
    fun `another plan takes the error away, restore always answers`() = runTest(dispatcher) {
        val model = paywall(behaviour = Behaviour.Fails)
        model.buy(activity)
        settle()
        assertEquals(RcBannerTone.Bad, model.now.notice?.tone)
        model.pick(StorePlan.Lifetime)
        assertNull(model.now.notice)
        model.restore()
        settle()
        assertNotNull(model.now.notice)
    }

    @Test
    fun `without plans, and where nothing is for sale`() = runTest(dispatcher) {
        assertNull(paywall(behaviour = Behaviour.Offline).now.offer)
        val closed = paywall(isOpen = false)
        assertEquals(PaywallPage.Closed, closed.now.page)
        assertNull(closed.now.offer)
        assertEquals("Tournaments need a membership.", paywall(returnTo = "/tournaments").now.notice?.text)
    }

    @Test
    fun `a paused membership and a payment that Google Play could not take are not bought again`() = runTest(dispatcher) {
        assertEquals(PaywallPage.Elsewhere, paywall(PaywallReason.Paused).now.page)
        assertEquals(PaywallPage.Offers, paywall(PaywallReason.PaymentFailed).now.page)
        session.update { person(Entitlement(managedBy = "google_play")) }
        val held = paywall(PaywallReason.PaymentFailed)
        assertEquals(PaywallPage.Elsewhere, held.now.page)
        assertEquals(PaywallNotice.Help.ManageInStore, held.now.notice?.help)
        session.update { person(Entitlement(currentPeriodEnd = "2026-12-20T00:00:00Z")) }
        assertEquals(
            "Your membership ended on 20 Dec 2026. Renew to pick up where you left off.", paywall(PaywallReason.Expired).now.notice?.text,
        )
    }

    @Test
    fun `a membership from another device ends the paywall`() = runTest(dispatcher) {
        val model = paywall()
        session.update { person(Entitlement(member = true, entitled = true)) }
        settle()
        assertEquals(PaywallPage.Welcome, model.now.page)
        assertNull(model.now.notice)
    }

    @Test
    fun `a member who follows a link to the prices is not sold a second membership`() = runTest(dispatcher) {
        session.update { person(Entitlement(member = true, entitled = true)) }
        val model = paywall()
        settle()
        assertEquals(PaywallPage.Elsewhere, model.now.page)
        assertEquals(PaywallNotice.Help.OpenMembership, model.now.notice?.help)
    }

    @Test
    fun `a payment that waits for approval is not made twice`() = runTest(dispatcher) {
        val model = paywall(behaviour = Behaviour.Pending)
        assertFalse(model.now.hasPurchase)
        model.buy(activity)
        settle()
        assertTrue(model.now.hasPurchase)
        assertEquals(PaywallPage.Offers, model.now.page)
    }

    @Test
    fun `a payment that was declined puts the plans back`() = runTest(dispatcher) {
        val store = FixtureStore(Behaviour.Pending, pauseMillis = 0)
        val model = PaywallViewModel(PaywallReason.TrialAvailable, null, session, center(store, isOpen = true), clock, NoHaptics).also { settle() }
        model.buy(activity)
        settle()
        store.takeBack()
        model.cameBack()
        settle()
        assertFalse(model.now.hasPurchase)
        assertEquals("Coaching needs a membership.", model.now.notice?.text)
    }

    @Test
    fun `the plans come also when the store opens late`() = runTest(dispatcher) {
        val late = person()
        session.update { it.copy(user = it.user.copy(storeToken = null)) }
        val paywall = paywall()
        val membership = membership()
        assertEquals(PaywallPage.Closed, paywall.now.page)
        session.update { late }
        settle()
        assertEquals(PaywallPage.Offers, paywall.now.page)
        assertNotNull(paywall.now.offer)
        assertTrue(membership.now.purchases.products.isNotEmpty())
    }

    // The membership

    private fun TestScope.membership(behaviour: Behaviour = Behaviour.Buys) =
        MembershipViewModel(api, session, center(behaviour, isOpen = true), clock).also { settle() }

    private val MembershipViewModel.now get() = state.value

    @Test
    fun `leaving takes a reason and shows the end`() = runTest(dispatcher) {
        val model = membership()
        api.on("/api/subscription/cancel", """{"membership":${web("cancelling")}}""")
        model.startLeaving()
        assertEquals(Leaving.Page.Offer, model.now.leaving?.page)
        model.goOnLeaving()
        model.cancel("")
        settle()
        assertTrue(api.sentTo("/api/subscription/cancel").isEmpty())
        model.pick(CancelFeedback.Unused)
        model.cancel("  ")
        settle()
        assertEquals("""{"feedback":"unused","offerShown":"pause"}""", api.sentTo("/api/subscription/cancel").single().body.toString())
        assertEquals(Leaving.Page.Done, model.now.leaving?.page)
        assertEquals(MembershipViewState.Cancelling, model.now.view?.state)
        assertEquals(1, session.refreshes)
        model.stopLeaving()
        assertNull(model.now.leaving)
    }

    @Test
    fun `a pause that failed can be tried again with the same key`() = runTest(dispatcher) {
        val model = membership()
        model.startLeaving()
        api.on("/api/subscription/pause") { throw noNetwork() }
        model.pause()
        settle()
        assertEquals("Couldn’t reach the server. Nothing changed.", model.now.leaving?.problem)
        api.on("/api/subscription/pause") { throw failure(ApiErrorCode.CONFLICT, reason = "paused_recently") }
        model.pause()
        settle()
        assertEquals("You can pause once a year.", model.now.leaving?.problem)
        api.on("/api/subscription/pause", """{"membership":${web("paused")}}""")
        model.pause()
        settle()
        assertEquals(Leaving.Page.Paused, model.now.leaving?.page)
        val keys = api.sentTo("/api/subscription/pause").map { it.idempotencyKey }
        assertEquals(1, keys.toSet().size)
        model.stopLeaving()
        model.startLeaving()
        api.on("/api/subscription/pause", """{"membership":${web("paused")}}""")
        model.goOnLeaving()
        assertNotEquals(null, keys.first())
    }

    @Test
    fun `resume says when it renews, and a refusal has the server's words`() = runTest(dispatcher) {
        api.on("/api/billing/membership", web("cancelling"))
        val model = membership()
        api.on("/api/subscription/resume", """{"membership":${web("active")}}""")
        model.run(MembershipAction.Resume)
        assertEquals(MembershipAction.Resume, model.now.running)
        settle()
        assertEquals(Notice("Membership resumed. Renews 12 Jan.", isGood = true), model.now.notice)
        assertNull(model.now.running)
        model.noticeShown()
        api.on("/api/subscription/resume") { throw failure(ApiErrorCode.CONFLICT, message = "There is nothing to resume.") }
        model.run(MembershipAction.Resume)
        settle()
        assertEquals(Notice("There is nothing to resume.", isGood = false), model.now.notice)
    }

    @Test
    fun `a first load that failed can be tried again, a later one keeps the page`() = runTest(dispatcher) {
        api.on("/api/billing/membership") { throw noNetwork() }
        val model = membership()
        assertEquals("Check your connection and try again. Your plan is not affected.", model.now.failure)
        api.on("/api/billing/membership", web("active"))
        model.load()
        settle()
        assertEquals(MembershipViewState.Active, model.now.view?.state)
        api.on("/api/billing/membership") { throw noNetwork() }
        launch { model.refresh() }
        settle()
        assertEquals(MembershipViewState.Active, model.now.view?.state)
        assertNull(model.now.failure)
    }

    @Test
    fun `restore says that there is nothing`() = runTest(dispatcher) {
        val model = membership()
        model.restore()
        settle()
        assertEquals(true, model.now.notice?.isGood)
    }

    @Test
    fun `somebody who said Not Now and became a member has finished the set-up`() = runTest(dispatcher) {
        val preferences = FakePreferences()
        preferences.updateDevice { it.copy(planDeclinedBy = listOf("anna")) }
        session.update { it.copy(onboarding = OnboardingView("plan")) }
        api.on("/api/me/onboarding", """{"onboarding":{"step":"done","done":true}}""")
        backgroundScope.launch { SetupFinisher(api, session, preferences).follow() }
        settle()
        assertTrue(api.sentTo("/api/me/onboarding").isEmpty())
        session.update { it.copy(entitlement = Entitlement(entitled = true)) }
        settle()
        assertEquals(1, api.sentTo("/api/me/onboarding").size)
        assertTrue(session.me.user.onboarded)
    }
}
