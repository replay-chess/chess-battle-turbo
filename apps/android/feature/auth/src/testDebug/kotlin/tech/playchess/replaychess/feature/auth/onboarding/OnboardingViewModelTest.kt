package tech.playchess.replaychess.feature.auth.onboarding

import android.app.Activity
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.model.TrialState
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.feature.auth.FakeAnalytics
import tech.playchess.replaychess.feature.auth.FakeApi
import tech.playchess.replaychess.feature.auth.FakeClock
import tech.playchess.replaychess.feature.auth.FakePreferences
import tech.playchess.replaychess.feature.auth.FakeSession
import tech.playchess.replaychess.feature.auth.failure
import tech.playchess.replaychess.feature.auth.json
import tech.playchess.replaychess.feature.auth.noNetwork

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class OnboardingViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val api = FakeApi()
    private val session = FakeSession(person())
    private val preferences = FakePreferences()
    private val returns = LichessReturns("https://site.test")
    private val lichess = FixtureLichess(returns)
    private val activity: Activity = Robolectric.buildActivity(Activity::class.java).get()

    private fun person(step: String = "welcome", entitled: Boolean = false) = MeData(
        MeUser("anna", name = "Anna", storeToken = "token-anna"),
        Entitlement(entitled = entitled, trial = TrialState(eligible = true)),
        onboarding = OnboardingView(step = step),
    )

    @Before
    fun start() {
        Dispatchers.setMain(dispatcher)
        api.on(SAVE) { json("""{"onboarding":{"step":"level","done":false},"timeZone":"Asia/Kolkata"}""") }
        api.on("/api/accounts/chesscom/lookup", """{"status":"found","profile":{"username":"hikaru"},"ratings":{"blitz":{"rating":1350,"games":90}}}""")
        api.on("/api/accounts/chesscom/preview", """{"provider":"chesscom","account":{"status":"found","profile":{"username":"hikaru"}},"recent":[]}""")
        val linked = { site: String -> """{"account":{"provider":"$site","username":"hikaru","ratings":{"blitz":{"rating":1350,"games":90}}}}""" }
        api.on("/api/accounts/chesscom", linked("chesscom"))
        api.on("/api/accounts/lichess/exchange", linked("lichess"))
        api.on("/api/accounts/lichess/preview", """{"provider":"lichess","account":{"status":"found","profile":{"username":"hikaru"}},"recent":[]}""")
    }

    @After fun stop() = Dispatchers.resetMain()

    private fun TestScope.model(
        asked: OnboardingStep? = null,
        store: FixtureStore = FixtureStore(pauseMillis = 0),
        isOpen: Boolean = true,
        saved: SavedStateHandle = SavedStateHandle(),
    ): OnboardingViewModel {
        val center = PurchaseCenter(isOpen, store, api, session, FakeAnalytics(), backgroundScope).also { it.start(MutableStateFlow(true)) }
        val config = AppConfig("https://site.test", "", "", "dev", "1", 1, storePurchases = isOpen)
        val model = OnboardingViewModel(
            asked, api, session, center, lichess, returns, preferences, FakeAnalytics(), FakeClock(1_798_137_000_000), config, saved, backgroundScope,
        )
        model.clock = { testScheduler.currentTime }
        settle()
        return model
    }

    private fun TestScope.settle() {
        runCurrent()
        advanceTimeBy(50)
        runCurrent()
    }

    private val OnboardingViewModel.now get() = state.value

    private fun saves() = api.sentTo(SAVE).map { it.body.toString() }

    @Test
    fun `from the first page to a trial that has started`() = runTest(dispatcher) {
        val model = model()
        model.start()
        settle()
        assertEquals(OnboardingStep.Link, model.now.step)
        model.username.setTextAndPlaceCursorAtEnd("@Hikaru")
        model.lookUp()
        settle()
        assertTrue(model.lookupOf(model.now) is Lookup.Found)
        model.continueFromLink()
        settle()
        assertEquals(OnboardingStep.Confirm, model.now.step)
        model.thatsMe()
        settle()
        assertEquals(OnboardingStep.Level, model.now.step)
        assertEquals(RatingBand.From1200, model.now.band)
        assertEquals(1350, model.now.startRating)
        assertEquals("hikaru", session.me.accounts.single().username)
        model.saveLevel()
        settle()
        assertTrue(saves().last(), saves().last().contains("chesscom:blitz"))
        model.toggle(Goal.PlayFriends)
        model.saveGoals()
        settle()
        assertEquals(OnboardingStep.Plan, model.now.step)
        assertEquals(7, model.now.trialDays)

        api.on("/api/billing/iap/google") {
            session.server = person(step = "plan", entitled = true)
            json("""{"entitlement":{"state":"member","entitled":true},"membership":{"state":"trial"},"purchase":{"store":"google_play","result":"applied"}}""")
        }
        api.on(SAVE) { json("""{"onboarding":{"step":"done","done":true}}""") }
        model.buy(activity)
        settle()
        assertEquals(OnboardingStep.Done, model.now.step)
        assertTrue(model.now.canLeave)
        assertTrue(saves().last(), saves().last().contains("\"complete\":true"))
        // The gate opens only when the person leaves.
        assertFalse(session.me.user.onboarded)
    }

    @Test
    fun `a name that nobody has, a limit, and a name of somebody else`() = runTest(dispatcher) {
        val model = model(OnboardingStep.Link)
        model.username.setTextAndPlaceCursorAtEnd("no")
        model.lookUp()
        assertTrue(model.lookupOf(model.now) is Lookup.Problem)
        api.on("/api/accounts/chesscom/lookup") { throw failure(ApiErrorCode.NOT_FOUND, 404) }
        model.username.setTextAndPlaceCursorAtEnd("nobody123")
        assertNull(model.lookupOf(model.now))
        model.lookUp()
        settle()
        assertEquals(Lookup.NotFound("nobody123"), model.lookupOf(model.now))
        api.on("/api/accounts/chesscom/lookup") { throw failure(ApiErrorCode.RATE_LIMITED, 429, retryAfter = 30) }
        model.lookUp()
        settle()
        assertEquals(Lookup.Limited, model.now.lookup)
        assertTrue(model.now.secondsLeft in 29..30)
        advanceTimeBy(31_000)
        runCurrent()
        assertNull(model.now.lookup)
        api.on("/api/accounts/chesscom/lookup") { throw failure(ApiErrorCode.CONFLICT) }
        model.lookUp()
        settle()
        assertEquals(Lookup.LinkedElsewhere, model.now.lookup)
    }

    @Test
    fun `Lichess is linked with its own page`() = runTest(dispatcher) {
        val model = model(OnboardingStep.Link)
        model.connectLichess(activity)
        settle()
        assertTrue(lichess.opened.single().startsWith("https://lichess.org/oauth?"))
        assertEquals(OnboardingStep.Confirm, model.now.step)
        assertEquals(AccountProvider.Lichess, model.now.candidate?.provider)
        assertTrue(api.sentTo("/api/accounts/lichess/exchange").single().body.toString().contains("\"code\":\"fixture\""))
        assertNull(returns.pending.value)
        api.on("/api/accounts/lichess") { json("{}") }
        model.notMe()
        settle()
        assertEquals(OnboardingStep.Link, model.now.step)
        assertTrue(session.me.accounts.isEmpty())
    }

    @Test
    fun `Lichess says no, the page is closed, and an answer that nobody asked for stays`() = runTest(dispatcher) {
        lichess.error = "access_denied"
        val model = model(OnboardingStep.Link)
        model.connectLichess(activity)
        settle()
        assertEquals(LichessFailure.Denied.message, model.now.lichessProblem)
        assertNull(model.now.work)

        returns.offer("tech.playchess.app:/lichess?code=abc&state=of-the-settings")
        settle()
        assertEquals("abc", returns.pending.value?.code)
        assertTrue(api.sentTo("/api/accounts/lichess/exchange").isEmpty())
    }

    @Test
    fun `the app was stopped while Lichess was open`() = runTest(dispatcher) {
        val saved = SavedStateHandle(
            mapOf("lichess.verifier" to "v".repeat(64), "lichess.state" to "state-1", "lichess.askedAt" to System.currentTimeMillis()),
        )
        returns.offer("tech.playchess.app:/lichess?code=late&state=state-1")
        val model = model(OnboardingStep.Link, saved = saved)
        assertEquals(OnboardingStep.Confirm, model.now.step)
    }

    @Test
    fun `without a network the set-up goes on, and the answers follow`() = runTest(dispatcher) {
        api.on(SAVE) { throw noNetwork() }
        val model = model(OnboardingStep.Level)
        model.pick(RatingBand.Under800)
        model.saveLevel()
        advanceTimeBy(1_600)
        runCurrent()
        assertEquals(OnboardingStep.Goals, model.now.step)
        advanceTimeBy(20_000)
        runCurrent()
        assertEquals("Couldn’t save. We’ll retry.", model.now.notice)
        api.on(SAVE) { json("""{"onboarding":{"step":"plan","done":false}}""") }
        model.skipGoals()
        settle()
        assertTrue(saves().last(), saves().last().contains("under_800") && saves().last().contains("stop_blundering"))
    }

    @Test
    fun `Not Now opens the app on this phone, a member has no plan step`() = runTest(dispatcher) {
        val model = model(OnboardingStep.Plan)
        model.declinePlan()
        model.declinePlan()
        assertEquals(listOf("anna"), preferences.device.value.planDeclinedBy)
        session.server = person("goals", entitled = true)
        session.refresh()
        settle()
        assertEquals(OnboardingStep.Done, model.now.step)
    }

    @Test
    fun `a payment that waits, and one that the server does not know yet`() = runTest(dispatcher) {
        val waiting = model(OnboardingStep.Plan, FixtureStore(FixtureStore.Behaviour.Pending, 0))
        waiting.buy(activity)
        settle()
        assertEquals(Waiting.Approval, waiting.now.waiting)
        assertEquals(OnboardingStep.Activating, waiting.now.step)

        val failing = model(OnboardingStep.Plan, FixtureStore(FixtureStore.Behaviour.Offline, 0))
        assertNull(failing.now.trialDays)
        failing.restore()
        settle()
        assertEquals(OnboardingStep.Plan, failing.now.step)
        assertTrue(failing.now.planProblem != null)
    }

    @Test
    fun `nobody is asked to buy what is bought already`() = runTest(dispatcher) {
        val store = FixtureStore(FixtureStore.Behaviour.Pending, 0)
        model(OnboardingStep.Plan, store).buy(activity)
        settle()
        // The app was closed, and opens at the plans again.
        val model = model(OnboardingStep.Plan, store)
        assertEquals(OnboardingStep.Activating, model.now.step)
        assertEquals(Waiting.Approval, model.now.waiting)
        model.back()
        assertEquals(OnboardingStep.Goals, model.now.step)
        model.saveGoals()
        settle()
        assertEquals(OnboardingStep.Activating, model.now.step)
        // Nobody agreed: the plans are for sale again.
        store.takeBack()
        model.checkAgain()
        settle()
        assertEquals(OnboardingStep.Plan, model.now.step)
        assertNull(model.now.waiting)
        assertTrue(model.now.offer(model.time, model.zone) != null)
    }

    @Test
    fun `the answers of one person never reach the account of the next one`() = runTest(dispatcher) {
        api.on(SAVE) { throw noNetwork() }
        val model = model(OnboardingStep.Level)
        model.pick(RatingBand.Under800)
        model.saveLevel()
        settle()
        assertEquals(1, saves().size)
        val ben = person().let { it.copy(user = it.user.copy(ref = "ben", storeToken = "token-ben")) }
        session.server = ben
        session.refresh()
        advanceTimeBy(30_000)
        runCurrent()
        assertEquals(1, saves().size)
        assertEquals(ben, session.me)
        assertNull(model.now.notice)
    }

    @Test
    fun `a membership that the server does not know leads back to the plans`() = runTest(dispatcher) {
        session.server = person("goals", entitled = true)
        session.refresh()
        val model = model(OnboardingStep.Goals)
        api.on(SAVE) { request ->
            if ("complete" in request.body.toString()) throw failure(ApiErrorCode.CONFLICT)
            session.server = person("plan")
            json("""{"onboarding":{"step":"plan","done":false}}""")
        }
        model.saveGoals()
        settle()
        assertEquals(OnboardingStep.Plan, model.now.step)
        assertFalse(model.now.isMember)
        assertTrue(model.now.offer(model.time, model.zone) != null)
    }

    @Test
    fun `nothing is for sale where purchases are switched off`() = runTest(dispatcher) {
        val model = model(OnboardingStep.Plan, isOpen = false)
        assertFalse(model.now.purchases.isOpen)
        assertNull(model.now.offer(model.time, model.zone))
    }

    private companion object {
        const val SAVE = "/api/me/onboarding"
    }
}
