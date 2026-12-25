package tech.playchess.replaychess.core.data.purchase

import android.app.Activity
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.TrialState
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.testing.FakeAnalytics
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class PurchaseCenterTest {
    private val activity: Activity = Robolectric.buildActivity(Activity::class.java).get()

    /** What `/api/me` says is what [server] holds; an update of the phone's copy does not reach it. */
    private class Session(var server: MeData?) : SessionStore {
        override val state = MutableStateFlow(view())
        var refreshes = 0

        private fun view() = server?.let { SessionState.SignedIn(it) } ?: SessionState.SignedOut

        override suspend fun refresh() {
            refreshes++
            state.value = view()
        }

        override suspend fun signOut() {
            server = null
            refresh()
        }

        override fun update(change: (MeData) -> MeData) {
            (state.value as? SessionState.SignedIn)?.let { state.value = it.copy(me = change(it.me)) }
        }
    }

    private fun person(token: String? = "token-anna", trial: Boolean = true, entitled: Boolean = false) =
        MeData(MeUser("anna", storeToken = token), Entitlement(entitled = entitled, trial = TrialState(eligible = trial)))

    private var answer: () -> JsonElement = { applied("applied") }
    private val api = FakeApi { answer() }
    private val foreground = MutableStateFlow(true)
    private val analytics = FakeAnalytics()

    private fun applied(result: String, entitled: Boolean = true) =
        json("""{"entitlement":{"state":"member","entitled":$entitled},"membership":{"state":"active"},"purchase":{"store":"google_play","result":"$result"}}""")

    private fun TestScope.center(session: SessionStore, store: StoreClient, isEnabled: Boolean = true) =
        PurchaseCenter(isEnabled, store, api, session, analytics, backgroundScope).also {
            it.start(foreground)
            runCurrent()
        }

    @Test
    fun `a purchase goes to the server and opens the membership`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        assertEquals(PurchaseAnswer.Active, center.buy(activity, StorePlan.Yearly, PurchaseSource.Paywall))
        val body = api.sentTo("/api/billing/iap/google").single().body.toString()
        assertEquals("""{"productId":"coaching","purchaseToken":"fixture.yearly"}""", body)
        // /api/me of the server was a moment behind: the membership stays.
        assertTrue(session.state.value.entitlement!!.entitled)
        assertEquals(1, session.refreshes)
        assertEquals(StoreActivity.None, center.state.value.activity)
        assertEquals(listOf("track checkout_started"), analytics.calls)
    }

    @Test
    fun `without a store token or with the switch off there is nothing to buy`() = runTest {
        val shut = center(Session(person(token = null)), FixtureStore())
        assertFalse(shut.state.value.isOpen)
        assertEquals(PurchaseAnswer.Unavailable, shut.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall))
        val off = center(Session(person()), FixtureStore(owned = listOf(FixtureStore.purchase(StorePlan.Monthly))), isEnabled = false)
        off.load()
        assertFalse(off.state.value.isOpen)
        assertEquals(StoreOffers.Unavailable, off.state.value.offers)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a trial is named only when the store gives it and the account has not used its own`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        assertEquals(7, center.state.value.product(StorePlan.Monthly)?.trialDays)
        session.server = person(trial = false)
        session.refresh()
        runCurrent()
        assertNull(center.state.value.product(StorePlan.Monthly)?.trialDays)
        val none = center(Session(person()), FixtureStore(FixtureStore.Behaviour.NoTrial))
        none.load()
        assertNull(none.state.value.product(StorePlan.Monthly)?.trialDays)
    }

    @Test
    fun `a payment that is approved later opens the membership by itself`() = runTest {
        val session = Session(person())
        val store = FixtureStore(FixtureStore.Behaviour.Pending)
        val center = center(session, store)
        center.load()
        assertEquals(PurchaseAnswer.WaitingForApproval, center.buy(activity, StorePlan.Monthly, PurchaseSource.Onboarding))
        assertTrue(center.state.value.isWaitingForApproval)
        assertTrue(api.sent.isEmpty())
        store.arrive(FixtureStore.purchase(StorePlan.Monthly, "token-anna"))
        runCurrent()
        assertTrue(session.state.value.entitlement!!.entitled)
        assertFalse(center.state.value.isWaitingForApproval)
    }

    @Test
    fun `a lost answer is asked for again when the app comes to the front`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        answer = { throw noNetwork() }
        assertEquals(PurchaseAnswer.NotActivated, center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall))
        assertTrue(center.state.value.hasUnsentPurchase)
        foreground.value = false
        runCurrent()
        answer = { applied("applied") }
        foreground.value = true
        runCurrent()
        assertTrue(session.state.value.entitlement!!.entitled)
        assertFalse(center.state.value.hasUnsentPurchase)
    }

    @Test
    fun `check again sends the purchase, then asks the server`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        answer = { throw failure(503, "not_configured") }
        center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall)
        assertEquals(PurchaseAnswer.NotActivated, center.checkAgain())
        answer = { applied("applied") }
        assertEquals(PurchaseAnswer.Active, center.checkAgain())
        // Nothing was bought here, but the server knows a membership.
        val member = center(Session(person(entitled = true)), FixtureStore())
        assertEquals(PurchaseAnswer.Active, member.checkAgain())
    }

    @Test
    fun `restore has an answer for every case`() = runTest {
        assertEquals(PurchaseAnswer.NothingToRestore, center(Session(person()), FixtureStore()).restore())
        assertEquals(PurchaseAnswer.OtherAccount, center(Session(person()), FixtureStore(FixtureStore.Behaviour.Other)).restore())
        assertEquals(PurchaseAnswer.Offline, center(Session(person()), FixtureStore(FixtureStore.Behaviour.Offline)).restore())
        val owned = listOf(FixtureStore.purchase(StorePlan.Lifetime, "token-anna", acknowledged = true))
        assertEquals(PurchaseAnswer.Active, center(Session(person(entitled = true)), FixtureStore(owned = owned)).restore())
        val waiting = listOf(FixtureStore.purchase(StorePlan.Monthly, "token-anna").copy(isPending = true))
        assertEquals(PurchaseAnswer.WaitingForApproval, center(Session(person()), FixtureStore(owned = waiting)).restore())
    }

    @Test
    fun `the server's refusals are told apart`() = runTest {
        for ((reason, expected) in listOf(
            "purchase_in_use" to PurchaseAnswer.OtherAccount,
            "purchase_unbound" to PurchaseAnswer.OtherAccount,
            "purchase_stale" to PurchaseAnswer.NotActivated,
        )) {
            val center = center(Session(person()), FixtureStore())
            answer = { throw failure(409, ApiErrorCode.CONFLICT, """{"reason":"$reason"}""") }
            assertEquals(reason, expected, center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall))
            assertEquals(reason, expected == PurchaseAnswer.NotActivated, center.state.value.hasUnsentPurchase)
        }
        for ((result, expected) in listOf(
            "beside_web" to PurchaseAnswer.BesideWeb,
            "beside_store" to PurchaseAnswer.BesideStore,
            "pending" to PurchaseAnswer.WaitingForApproval,
        )) {
            answer = { applied(result) }
            val center = center(Session(person()), FixtureStore())
            assertEquals(result, expected, center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall))
        }
    }

    @Test
    fun `purchases of another account and known ones are left alone`() = runTest {
        val owned = listOf(
            FixtureStore.purchase(StorePlan.Monthly, "token-ben"),
            FixtureStore.purchase(StorePlan.Lifetime, "token-anna", acknowledged = true),
        )
        center(Session(person(entitled = true)), FixtureStore(owned = owned))
        assertTrue(api.sent.isEmpty())
        // Not a member although Google Play says it is paid: the server has to look at it.
        center(Session(person()), FixtureStore(owned = owned))
        assertEquals(1, api.sent.map { it.body }.distinct().size)
    }

    @Test
    fun `the answer about a purchase never reaches the next person`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        val ben = MeData(MeUser("ben", storeToken = "token-ben"), Entitlement())
        answer = {
            session.state.value = SessionState.SignedIn(ben)
            applied("applied")
        }
        assertEquals(PurchaseAnswer.Cancelled, center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall))
        assertEquals(ben, (session.state.value as SessionState.SignedIn).me)
        session.state.value = SessionState.SignedIn(person())
        answer = {
            session.state.value = SessionState.SignedIn(ben)
            throw failure(503, "not_configured")
        }
        center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall)
        assertFalse(center.state.value.hasUnsentPurchase)
    }

    @Test
    fun `the server hears of a payment also when the screen is closed`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore())
        center.load()
        val screen = launch { center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall) }
        answer = {
            screen.cancel()
            applied("applied")
        }
        screen.join()
        runCurrent()
        assertTrue(session.state.value.entitlement!!.entitled)
        assertEquals(StoreActivity.None, center.state.value.activity)
    }

    @Test
    fun `a payment that was declined or given back is not waited for`() = runTest {
        val store = FixtureStore(FixtureStore.Behaviour.Pending)
        val center = center(Session(person()), store)
        center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall)
        center.recheck()
        assertTrue(center.state.value.isWaitingForApproval)
        store.takeBack()
        center.recheck()
        assertFalse(center.state.value.isWaitingForApproval)

        answer = { throw noNetwork() }
        val paid = FixtureStore()
        val other = center(Session(person()), paid)
        other.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall)
        assertTrue(other.state.value.hasUnsentPurchase)
        paid.takeBack()
        assertEquals(PurchaseAnswer.NothingToRestore, other.checkAgain())
        assertFalse(other.state.value.hasUnsentPurchase)
    }

    @Test
    fun `the person who left takes the state along`() = runTest {
        val session = Session(person())
        val center = center(session, FixtureStore(FixtureStore.Behaviour.Pending))
        center.load()
        center.buy(activity, StorePlan.Monthly, PurchaseSource.Paywall)
        assertTrue(center.state.value.isOpen)
        session.signOut()
        runCurrent()
        assertFalse(center.state.value.isOpen)
        assertFalse(center.state.value.isWaitingForApproval)
    }
}
