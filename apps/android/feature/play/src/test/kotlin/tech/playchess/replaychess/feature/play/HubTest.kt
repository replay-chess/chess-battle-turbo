package tech.playchess.replaychess.feature.play

import androidx.compose.runtime.snapshots.Snapshot
import io.mockk.every
import io.mockk.mockk
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.PlayPreferences
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.DeviceGame
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.hub.HubChoices
import tech.playchess.replaychess.feature.play.hub.HubContext
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.hub.HubFailure
import tech.playchess.replaychess.feature.play.hub.HubPhase
import tech.playchess.replaychess.feature.play.hub.HubSelection
import tech.playchess.replaychess.feature.play.hub.LegendSearch
import tech.playchess.replaychess.feature.play.hub.PlayHubModel
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.Ways
import tech.playchess.replaychess.feature.testing.FakeAnalytics
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakePreferences
import tech.playchess.replaychess.feature.testing.FakeRealtime
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.FakeStatus
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.MainRule

/** The next way a view model sends its screen; null when it sends none. */
@OptIn(ExperimentalCoroutinesApi::class)
internal fun TestScope.nextWay(ways: Ways): Go? {
    val next = backgroundScope.async { ways.flow.first() }
    runCurrent()
    return if (next.isCompleted) next.getCompleted() else null.also { next.cancel() }
}

internal fun quietUserEvents(events: MutableSharedFlow<UserEvent> = MutableSharedFlow()): UserEvents = mockk {
    every { this@mockk.events } returns events
    every { resync } returns MutableSharedFlow()
}

/** Games on the phone, in memory. */
internal class MemoryGames : DeviceGames {
    val games = mutableListOf<DeviceGame>()

    override suspend fun start(startFen: String, human: Side, botElo: Int, clock: ClockSeconds?): DeviceGame =
        DeviceGame("device-${games.size + 1}", startFen, human, botElo, clock, FakeClock.NOW).also { games += it }

    override suspend fun game(ref: String): DeviceGame? = games.firstOrNull { it.ref == ref }

    override suspend fun save(ref: String, journal: BotJournal) = Unit

    override suspend fun remove(ref: String) {
        games.removeAll { it.ref == ref }
    }

    override suspend fun unfinished(): DeviceGame? = games.lastOrNull()
}

class HubSelectionTest {
    private val hub = runBlocking { FixtureClient().send(PlayApi.hub()).data }
    private val positions = hub.positions

    private fun selection(
        setup: PlaySetup = PlaySetup(),
        prefs: PlayPreferences = PlayPreferences(),
        rating: Int? = null,
        pod: Boolean = true,
        isMember: Boolean = true,
    ) = HubSelection.of(HubChoices.of(setup, prefs), prefs, HubContext(positions, pod, rating, isMember))

    @Test
    fun `without anything it is online, 5+3, a random colour, rated`() {
        val s = selection()
        assertEquals(PlayTab.Online, s.tab)
        assertEquals(ClockPreset.Blitz5Plus3, s.clock)
        assertEquals(ColorChoice.Random, s.color)
        assertEquals(1200, s.strength)
        assertTrue(s.friendRated)
        assertEquals(positions.first().slug, s.position?.slug)
        assertEquals(OnlineStart.Legend, s.onlineStart)
        assertEquals(OnlineStart.Start, selection(pod = false).onlineStart)
    }

    @Test
    fun `the preferences win over the defaults, the link over the preferences`() {
        val prefs = PlayPreferences(lastTab = "bot", tc = "10+0", colorBot = "black", botStrength = 1600)
        val remembered = selection(prefs = prefs)
        assertEquals(PlayTab.Bot, remembered.tab)
        assertEquals(ClockPreset.Rapid10, remembered.clock)
        assertEquals(ColorChoice.Black, remembered.color)
        assertEquals(1600, remembered.strength)
        val linked = selection(PlaySetup(PlayTab.Online, clock = ClockPreset.Bullet1, color = ColorChoice.White), prefs)
        assertEquals(PlayTab.Online, linked.tab)
        assertEquals(ClockPreset.Bullet1, linked.clock)
        assertEquals(ColorChoice.White, linked.color)
    }

    @Test
    fun `the colour of a link is for the tab that it opens`() {
        val choices = HubChoices.of(PlaySetup(PlayTab.Online, color = ColorChoice.Black), PlayPreferences()).copy(tab = PlayTab.Bot)
        assertEquals(ColorChoice.White, HubSelection.of(choices, PlayPreferences(), HubContext()).color)
    }

    @Test
    fun `a username opens the Friend tab, an opening the Bot tab, and no membership the Bot tab`() {
        assertEquals(PlayTab.Friend, selection(PlaySetup(opponent = "sam")).tab)
        assertEquals(PlayTab.Bot, selection(PlaySetup(opening = "italian-game")).tab)
        assertEquals(PlayTab.Bot, selection(isMember = false).tab)
        assertEquals(PlayTab.Online, selection(PlaySetup(PlayTab.Online), isMember = false).tab)
    }

    @Test
    fun `the strength is the step nearest to the rating, a tie goes down`() {
        val steps = mapOf(100 to 400, 600 to 400, 601 to 800, 1107 to 1200, 1400 to 1200, 1801 to 2000, 2900 to 2000)
        for ((rating, step) in steps) assertEquals(step, selection(rating = rating).strength, "$rating")
    }

    @Test
    fun `a legend position starts from the side of its hero`() {
        assertEquals(ColorChoice.Black, selection(PlaySetup(PlayTab.Legend, "byrne-fischer-1956")).color)
        assertEquals(ColorChoice.White, selection(PlaySetup(PlayTab.Legend, "opera-game")).color)
        assertEquals(positions.first().slug, selection(PlaySetup(PlayTab.Legend, "gone")).position?.slug)
    }

    @Test
    fun `a friend game from a position is rated only when the position is balanced`() {
        val s = selection(PlaySetup(PlayTab.Friend, friendStart = FriendStart.Legend))
        assertFalse(s.newChallenge(emptyList()).rated)
        assertTrue(s.newChallenge(hub.ratedSlugs).rated)
        assertTrue(selection(PlaySetup(PlayTab.Friend)).newChallenge(emptyList()).rated)
        assertFalse(selection(PlaySetup(PlayTab.Friend, rated = false)).newChallenge(emptyList()).rated)
    }

    @Test
    fun `a practice position is played at its own clock`() {
        val s = selection(PlaySetup(PlayTab.Legend, "topalov-shirov-1998", ClockPreset.Bullet1))
        assertEquals(ClockPreset.Blitz3Plus2, s.shownClock(practice = true))
        assertEquals(ClockPreset.Bullet1, s.shownClock(practice = false))
    }

    @Test
    fun `the search looks at the start of every word`() {
        val counts = mapOf(
            "tal" to 0, "mor" to 1, "MORPHY paris" to 1, "1999" to 1, "kasp top" to 1, "m" to 5, "  " to 5, "rosen" to 1, "attack" to 2, "zzz" to 0,
        )
        for ((query, count) in counts) assertEquals(count, LegendSearch.filter(positions, query).size, query)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class PlayHubModelTest {
    @get:Rule
    val main = MainRule()

    private val prefs = FakePreferences()
    private val realtime = FakeRealtime()
    private val games = MemoryGames()
    private val links = ChallengeLinks()

    private fun TestScope.hub(setup: PlaySetup, api: FixtureClient = FixtureClient(), scenario: String = "member-default"): PlayHubModel {
        val model = PlayHubModel(
            setup, api, FakeSession(scenario), prefs, realtime, FakeStatus(), FakeClock { testScheduler.currentTime }, FakeAnalytics(), games, links,
            quietUserEvents(),
        )
        model.load()
        runCurrent()
        return model
    }

    @Test
    fun `online goes to the queue with the choices`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup(PlayTab.Online, clock = ClockPreset.Rapid10, color = ColorChoice.White, onlineStart = OnlineStart.Start))
        assertEquals(HubPhase.Ready, model.state.value.facts.phase)
        model.play()
        val queue = AppRoute.Queue(ClockPreset.Rapid10, ColorChoice.White, OnlineStart.Start)
        assertEquals(Go.Push(queue), nextWay(model.ways))
    }

    @Test
    fun `a legend position goes to its own start`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup(PlayTab.Legend, "opera-game"))
        assertTrue(model.state.value.isClockLocked)
        model.play()
        assertEquals(Go.Push(AppRoute.LegendGame("opera-game", LegendEntry.PlayHub, ColorChoice.White)), nextWay(model.ways))
    }

    @Test
    fun `a position that the search hides is not played`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup(PlayTab.Legend, "opera-game"))
        model.query.edit { append("fischer") }
        Snapshot.sendApplyNotifications()
        runCurrent()
        assertFalse(model.state.value.canPlay)
        assertEquals(HubCopy.PICK_POSITION, model.state.value.blockedNote)
        model.play()
        assertNull(nextWay(model.ways))
        model.choosePosition("byrne-fischer-1956")
        runCurrent()
        assertTrue(model.state.value.canPlay)
    }

    @Test
    fun `a friend game makes one link and opens it`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = hub(PlaySetup(PlayTab.Friend, clock = ClockPreset.Blitz5Plus3), api)
        model.play()
        model.play() // the second tap of a double tap
        val way = assertIs<Go.Push>(nextWay(model.ways))
        val code = assertIs<AppRoute.ChallengeShare>(way.route).code
        assertTrue(code in assertNotNull(links[code]).created.url)
        assertEquals(1, api.requests.count { it == "POST /api/challenges" })
    }

    @Test
    fun `choices are remembered, the colour of a friend game is not`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup(PlayTab.Bot))
        model.chooseClock(ClockPreset.Blitz3Plus2)
        model.chooseStrength(1600)
        model.chooseColor(ColorChoice.Black)
        val play = prefs.preferences.value.play
        assertEquals(PlayPreferences(tc = "3+2", botStrength = 1600, colorBot = "black"), play)
        model.chooseTab(PlayTab.Friend)
        model.chooseColor(ColorChoice.Black)
        runCurrent()
        assertEquals("friend", prefs.preferences.value.play.lastTab)
        assertEquals(ColorChoice.Black, model.state.value.selection.color)
        model.chooseTab(PlayTab.Online)
        runCurrent()
        assertEquals(ColorChoice.Random, model.state.value.selection.color)
    }

    @Test
    fun `without a membership the bot plays on the phone, and everything else shows the membership card`() = runTest(main.dispatcher) {
        val api = FixtureClient("non-member")
        val model = hub(PlaySetup(), api, "non-member")
        val state = model.state.value
        assertEquals(PlayTab.Bot, state.selection.tab)
        assertNull(state.gate)
        assertTrue(state.canPlay)
        assertEquals(HubCopy.DEVICE_GAME, state.remark)
        assertTrue(api.requests.none { "/api/play/hub" in it })
        model.play()
        val game = games.also { runCurrent() }.games.single()
        assertEquals(Go.Push(AppRoute.Game(game.ref)), nextWay(model.ways))
        assertTrue(DeviceGames.isDeviceGame(game.ref))
        assertTrue(api.requests.none { it.startsWith("POST") })
        model.chooseTab(PlayTab.Friend)
        runCurrent()
        val gate = assertNotNull(model.state.value.gate)
        model.openPaywall()
        assertEquals(Go.Paywall(gate), nextWay(model.ways))
    }

    @Test
    fun `offline says so`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup(PlayTab.Bot))
        realtime.status.value = RealtimeStatus.Offline
        runCurrent()
        assertFalse(model.state.value.canPlay)
        assertEquals(HubCopy.OFFLINE, model.state.value.blockedNote)
    }

    @Test
    fun `a server error stays on the hub with a way to try again`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.problems[""] = FixtureClient.BROKEN
        val model = hub(PlaySetup(PlayTab.Bot), api)
        assertIs<HubPhase.Failed>(model.state.value.facts.phase)
        api.problems.clear()
        model.retry()
        runCurrent()
        assertEquals(HubPhase.Ready, model.state.value.facts.phase)
    }

    @Test
    fun `a game that is not made says why, and another choice takes the words away`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = hub(PlaySetup(PlayTab.Bot), api)
        api.problems["/api/games"] = FixtureClient.BROKEN
        model.play()
        runCurrent()
        assertIs<HubFailure.Error>(model.state.value.facts.failure)
        assertFalse(model.state.value.facts.isCreating)
        model.chooseStrength(800)
        runCurrent()
        assertNull(model.state.value.facts.failure)
    }

    @Test
    fun `the way to the tournaments is there when there are some`() = runTest(main.dispatcher) {
        val model = hub(PlaySetup())
        assertTrue(model.state.value.facts.hasTournaments)
        model.openTournaments()
        assertEquals(Go.Push(AppRoute.Tournaments()), nextWay(model.ways))
    }
}
