package tech.playchess.replaychess.feature.play

import io.mockk.every
import io.mockk.mockk
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.ChallengeStatus
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.play.accept.AcceptPhase
import tech.playchess.replaychess.feature.play.accept.Accepting
import tech.playchess.replaychess.feature.play.accept.ChallengeAcceptModel
import tech.playchess.replaychess.feature.play.accept.DeadLink
import tech.playchess.replaychess.feature.play.accept.JoinState
import tech.playchess.replaychess.feature.play.challenge.ChallengeCopy
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.challenge.ChallengeShareModel
import tech.playchess.replaychess.feature.play.challenge.SharePhase
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.hub.PlayHubModel
import tech.playchess.replaychess.feature.play.legend.LegendPhase
import tech.playchess.replaychess.feature.play.legend.LegendStartModel
import tech.playchess.replaychess.feature.play.shared.SharedPhase
import tech.playchess.replaychess.feature.play.shared.SharedPositionCopy
import tech.playchess.replaychess.feature.play.shared.SharedPositionModel
import tech.playchess.replaychess.feature.play.shared.toBotGame
import tech.playchess.replaychess.feature.play.shared.toChallenge
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.Viewer
import tech.playchess.replaychess.feature.testing.FakeAnalytics
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakePreferences
import tech.playchess.replaychess.feature.testing.FakePush
import tech.playchess.replaychess.feature.testing.FakeRealtime
import tech.playchess.replaychess.feature.testing.FakeSenses
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.FakeStatus
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.MainRule
import tech.playchess.replaychess.feature.testing.ORIGIN
import tech.playchess.replaychess.feature.testing.TEST_CONFIG
import tech.playchess.replaychess.feature.testing.personOf

class ChallengeRulesTest {
    private val base: Challenge = runBlocking { FixtureClient().send(PlayApi.challenge("DH43FVR9")).data }

    @Test
    fun `every state of a link, for everybody who can open it`() {
        val me = personOf("member-default").me!!
        val lapsed = personOf("lapsed").me!!
        val open = base.copy(status = ChallengeStatus.Open, gameRef = null)
        assertEquals(JoinState.Guest, JoinState.of(open, null))
        assertEquals(JoinState.Ready, JoinState.of(open, me))
        assertIs<JoinState.Paywall>(JoinState.of(open, lapsed))
        assertEquals(JoinState.Started("g1"), JoinState.of(open.copy(status = ChallengeStatus.Accepted, gameRef = "g1"), null))
        assertEquals(JoinState.Unavailable(DeadLink.Expired), JoinState.of(open.copy(status = ChallengeStatus.Expired), me))
        for (status in listOf(ChallengeStatus.Cancelled, ChallengeStatus.Unavailable, ChallengeStatus.Unknown)) {
            assertEquals(JoinState.Unavailable(DeadLink.Unknown), JoinState.of(open.copy(status = status), me), "$status")
        }
        // The link still works for everybody else after one person said no.
        assertEquals(JoinState.Ready, JoinState.of(open.copy(status = ChallengeStatus.Declined), me))
        val own = open.copy(creator = open.creator.copy(ref = me.user.ref))
        assertEquals(JoinState.Own, JoinState.of(own, me))
        assertEquals(JoinState.Mine("g1"), JoinState.of(own.copy(status = ChallengeStatus.Accepted, gameRef = "g1"), me))
        assertEquals(JoinState.Unavailable(DeadLink.Unknown), JoinState.of(own.copy(status = ChallengeStatus.Cancelled), me))
    }

    @Test
    fun `links of the first version of the site are recognised`() {
        assertTrue(JoinState.isLegacy("cmh2k3j4h5k6j7h8g9f0a1b2c"))
        assertFalse(JoinState.isLegacy("DH43FVR9"))
    }

    @Test
    fun `the words agree with the options of the link`() {
        assertEquals("You play Black", ChallengeCopy.colourLine(base.copy(creatorColor = ColorChoice.White)))
        val plain = base.copy(creatorColor = ColorChoice.Random, position = null, startFrom = ChallengeStart.Start, rated = false)
        assertEquals("Random, decided when you accept", ChallengeCopy.colourLine(plain))
        assertTrue(ChallengeCopy.overline(plain).endsWith("casual · from the start"))
        assertEquals("From the standard start. Your colour is decided when you accept.", ChallengeCopy.acceptBody(plain))
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class ChallengeModelsTest {
    @get:Rule
    val main = MainRule()

    private val links = ChallengeLinks()
    private val realtime = FakeRealtime()
    private val senses = FakeSenses()
    private val events = MutableSharedFlow<UserEvent>(extraBufferCapacity = 4)
    private val push = FakePush()

    private fun TestScope.accept(code: String, api: FixtureClient = FixtureClient(), scenario: String = "member-default"): ChallengeAcceptModel {
        val model = ChallengeAcceptModel(code, api, FakeSession(scenario))
        model.load()
        runCurrent()
        return model
    }

    @Test
    fun `accepting opens the game, once`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = accept("DH43FVR9", api)
        assertIs<AcceptPhase.Loaded>(model.state.value.phase)
        model.accept()
        model.accept()
        val route = assertIs<Go.Replace>(nextWay(model.ways)).route
        assertIs<AppRoute.Game>(route)
        assertEquals(1, api.requests.count { it.startsWith("POST") && it.endsWith("/accept") })
        // Until the game covers it, the button does not offer itself again.
        assertEquals(Accepting.Joining, model.state.value.accepting)
    }

    @Test
    fun `a refusal that changes nothing on the page is said`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = accept("DH43FVR9", api)
        api.problems["/accept"] = ApiError(ApiErrorCode.CONFLICT, status = 409)
        model.accept()
        runCurrent()
        assertEquals("Couldn’t accept. Try again.", model.state.value.problem?.text)
        assertEquals(Accepting.No, model.state.value.accepting)
        // The link is gone: the page says so itself.
        api.problems["/api/challenges/DH43FVR9"] = ApiError(ApiErrorCode.NOT_FOUND, status = 404)
        model.accept()
        runCurrent()
        assertEquals(AcceptPhase.Missing(DeadLink.Unknown), model.state.value.phase)
        assertNull(model.state.value.problem)
    }

    @Test
    fun `a lost connection while accepting is tried once more, then it says so`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = accept("DH43FVR9", api)
        api.problems["/accept"] = ApiError(ApiErrorCode.NETWORK)
        model.accept()
        advanceTimeBy(1_001)
        runCurrent()
        assertEquals(2, api.requests.count { it.endsWith("/accept") })
        assertNotNull(model.state.value.problem)
        api.problems.clear()
        model.accept()
        assertIs<Go.Replace>(nextWay(model.ways))
    }

    @Test
    fun `an unknown code is a dead link, an old one says so without asking`() = runTest(main.dispatcher) {
        assertEquals(AcceptPhase.Missing(DeadLink.Unknown), accept("ZZZZZZZZ").state.value.phase)
        val api = FixtureClient()
        assertEquals(AcceptPhase.Missing(DeadLink.Legacy), accept("cmh2k3j4h5k6j7h8g9f0a1b2c", api).state.value.phase)
        assertTrue(api.requests.isEmpty())
    }

    @Test
    fun `a guest comes back to the invitation after signing in`() = runTest(main.dispatcher) {
        val model = accept("DH43FVR9", FixtureClient("signed-out"), "signed-out")
        model.signIn()
        assertEquals(Go.Push(AppRoute.SignIn(returnTo = "/join/DH43FVR9")), nextWay(model.ways))
    }

    private fun TestScope.share(code: String, api: FixtureClient = FixtureClient()): ChallengeShareModel {
        val model = ChallengeShareModel(
            code, api, FakeSession(), TEST_CONFIG, FakeClock { testScheduler.currentTime }, senses, senses, links, push, realtime, HandledHere(), quietUserEvents(events),
        )
        model.load()
        runCurrent()
        return model
    }

    /** What the hub does. */
    private fun TestScope.created(api: FixtureClient): String {
        val hub = PlayHubModel(
            PlaySetup(PlayTab.Friend), api, FakeSession(), FakePreferences(), realtime, FakeStatus(), FakeClock(), FakeAnalytics(), MemoryGames(), links,
            quietUserEvents(),
        )
        hub.load()
        runCurrent()
        hub.play()
        return assertIs<AppRoute.ChallengeShare>(assertIs<Go.Push>(nextWay(hub.ways)).route).code
    }

    @Test
    fun `my own link waits, and cancelling ends it`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val code = created(api)
        val model = share(code, api)
        assertEquals(SharePhase.Waiting, model.state.value.phase)
        assertTrue("/join/$code" in model.state.value.url)
        assertEquals(listOf(RealtimeHold.Lobby), realtime.holds)
        model.cancel()
        runCurrent()
        assertEquals(SharePhase.Cancelled, model.state.value.phase)
    }

    @Test
    fun `a new link has a limit for a minute and one for a day`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = share(created(api), api)
        model.cancel()
        runCurrent()
        api.problems["/api/challenges"] = ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 40)
        model.createAgain()
        runCurrent()
        assertEquals(ChallengeCopy.TOO_MANY, model.state.value.problem)
        val day = buildJsonObject { put("window", "day") }
        api.problems["/api/challenges"] = ApiError(ApiErrorCode.RATE_LIMITED, status = 429, details = day)
        model.createAgain()
        runCurrent()
        assertEquals(HubCopy.DAILY_CAP, model.state.value.problem)
        assertFalse(model.state.value.isCreating)
        api.problems.clear()
        model.createAgain()
        assertIs<AppRoute.ChallengeShare>(assertIs<Go.Replace>(nextWay(model.ways)).route)
    }

    @Test
    fun `while the friend is awaited the app offers to tell when they join, once`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = share(created(api), api)
        assertFalse(model.state.value.offersPush)
        model.checkPush()
        assertTrue(model.state.value.offersPush)
        model.askForPush()
        assertEquals(Go.Present(AppRoute.NotificationPrompt(NotificationEntry.Challenge)), nextWay(model.ways))
        push.answer = PushAllowance.Blocked
        model.checkPush()
        assertFalse(model.state.value.offersPush)
    }

    @Test
    fun `the friend joins, it rings, and the game opens once`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val code = created(api)
        val model = share(code, api)
        val accepted = mockAccepted(code)
        events.emit(accepted)
        events.emit(accepted)
        runCurrent()
        assertEquals(SharePhase.Joined("g1"), model.state.value.phase)
        assertEquals(listOf(SoundCue.Notify), senses.sounds)
        model.openGame()
        advanceTimeBy(1_001)
        assertEquals(Go.Replace(AppRoute.Game("g1")), nextWay(model.ways))
        assertEquals(null, nextWay(model.ways))
    }

    private fun mockAccepted(code: String): UserEvent.ChallengeAccepted = mockk {
        every { this@mockk.code } returns code
        every { gameRef } returns "g1"
    }

    @Test
    fun `somebody else's link becomes the page with Accept`() = runTest(main.dispatcher) {
        assertEquals(Go.Replace(AppRoute.ChallengeInvite("DH43FVR9")), nextWay(share("DH43FVR9").ways))
    }

    // Legend practice

    private fun TestScope.legend(api: FixtureClient = FixtureClient(), scenario: String = "member-default", entry: LegendEntry = LegendEntry.PlayHub) =
        LegendStartModel(AppRoute.LegendGame("opera-game", entry, null), api, FakeSession(scenario), FakeClock()).also { runCurrent() }

    @Test
    fun `a legend position opens its game`() = runTest(main.dispatcher) {
        assertIs<AppRoute.Game>(assertIs<Go.Replace>(nextWay(legend().ways)).route)
        // "Next" is always a new one.
        val api = FixtureClient()
        legend(api, entry = LegendEntry.Next)
        assertTrue(api.requests.any { it == "POST /api/games" })
    }

    @Test
    fun `without a membership it says what is missing and sends nothing`() = runTest(main.dispatcher) {
        val api = FixtureClient("non-member")
        val model = legend(api, "non-member")
        assertIs<LegendPhase.Paywall>(model.state.value.phase)
        assertTrue(api.requests.none { it.startsWith("POST") })
    }

    @Test
    fun `a legend game that does not start can be tried again`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.problems[""] = FixtureClient.BROKEN
        val model = legend(api)
        assertIs<LegendPhase.Failed>(model.state.value.phase)
        api.problems.clear()
        model.start()
        assertIs<Go.Replace>(nextWay(model.ways))
    }

    // Shared positions

    private fun TestScope.shared(code: String = "nt3q5sa2", api: FixtureClient = FixtureClient(), scenario: String = "member-default") =
        SharedPositionModel(code, api, FakeSession(scenario), TEST_CONFIG, FakeClock(), links).also { runCurrent() }

    @Test
    fun `a shared position shows who shared it, its tags and its link`() = runTest(main.dispatcher) {
        val state = shared().state.value
        val position = assertIs<SharedPhase.Loaded>(state.phase).position
        assertEquals("Shared position · from vera_b", SharedPositionCopy.overline(position, isOwner = false))
        assertEquals(listOf("Black to move", "Linares 1998", "endgame"), SharedPositionCopy.tags(position))
        assertFalse(state.isOwner(position))
        assertTrue(state.canReport)
        assertEquals(Viewer.Member, state.viewer)
        assertEquals("$ORIGIN/s/nt3q5sa2", state.url)
    }

    @Test
    fun `a friend game from it is never rated, a bot game plays the side to move`() = runTest(main.dispatcher) {
        val model = shared()
        val position = assertIs<SharedPhase.Loaded>(model.state.value.phase).position
        val challenge = position.toChallenge()
        assertFalse(challenge.rated)
        assertEquals(ClockPreset.Blitz3Plus2.key, challenge.tc)
        val game = position.toBotGame()
        assertEquals(GameStart.Position("topalov-shirov-1998"), game.start)
        assertEquals(NewGameColor.Black, game.color)
        assertEquals(Side.BLACK, position.sideToMove)
        model.playBot(position)
        assertIs<AppRoute.Game>(assertIs<Go.Push>(nextWay(model.ways)).route)
    }

    @Test
    fun `a guest is asked to sign in, an unknown code is not found`() = runTest(main.dispatcher) {
        assertEquals(Viewer.Guest, shared(api = FixtureClient("signed-out"), scenario = "signed-out").state.value.viewer)
        assertEquals(SharedPhase.Missing, shared("zzzzzzzz").state.value.phase)
        assertIs<Viewer.Paywall>(shared(scenario = "lapsed").state.value.viewer)
    }

    @Test
    fun `the paywall of a server that knows better shows in place`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = shared(api = api)
        api.problems["/api/games"] = ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402)
        val position = assertIs<SharedPhase.Loaded>(model.state.value.phase).position
        model.playBot(position)
        runCurrent()
        assertIs<PaywallReason>(model.state.value.refused)
    }
}
