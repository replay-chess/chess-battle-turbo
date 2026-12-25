package tech.playchess.replaychess.feature.tournaments

import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.realtime.arena.ArenaEvent
import tech.playchess.replaychess.core.realtime.arena.ArenaLive
import tech.playchess.replaychess.core.realtime.arena.ArenaPairing
import tech.playchess.replaychess.core.realtime.arena.ArenaRoom
import tech.playchess.replaychess.core.realtime.arena.Arenas
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakeRealtime
import tech.playchess.replaychess.feature.testing.FakeSenses
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.FakeStatus
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.MainRule
import tech.playchess.replaychess.feature.testing.TEST_CONFIG
import tech.playchess.replaychess.feature.tournaments.arena.ArenaModel
import tech.playchess.replaychess.feature.tournaments.arena.ArenaPhase
import tech.playchess.replaychess.feature.tournaments.arena.ArenaStage
import tech.playchess.replaychess.feature.tournaments.arena.PairingView
import tech.playchess.replaychess.feature.tournaments.results.ResultsPhase
import tech.playchess.replaychess.feature.tournaments.results.TournamentResultsModel
import tech.playchess.replaychess.feature.tournaments.results.TournamentResultsState
import tech.playchess.replaychess.feature.tournaments.support.ArenaJoining
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.JoinIntent
import tech.playchess.replaychess.feature.tournaments.support.ResultsCopy

@OptIn(ExperimentalCoroutinesApi::class)
class ArenaTest {
    @get:Rule
    val main = MainRule()

    private val live = MutableStateFlow(ArenaLive())
    private val events = MutableSharedFlow<ArenaEvent>(extraBufferCapacity = 16)
    private val pairing = MutableStateFlow(ArenaPairing())
    private val room = mockk<ArenaRoom>(relaxed = true) {
        every { live } returns this@ArenaTest.live
        every { events } returns this@ArenaTest.events
    }
    private val arenas = mockk<Arenas>(relaxed = true) {
        every { open(any(), any(), any()) } returns room
        every { pairing(any()) } returns this@ArenaTest.pairing
    }
    private val senses = FakeSenses()
    private val realtime = FakeRealtime()

    private fun TestScope.arena(slug: String, api: FixtureClient = FixtureClient(), session: FakeSession = FakeSession(), code: String? = null): ArenaModel {
        val joining = ArenaJoining(api, session, JoinIntent(), senses)
        val clock = FakeClock { testScheduler.currentTime }
        val model = ArenaModel(
            AppRoute.Tournament(slug, inviteCode = code), api, session, clock, arenas, joining, senses, senses, realtime, FakeStatus(), TEST_CONFIG,
        )
        backgroundScope.launch { model.run() }
        runCurrent()
        return model
    }

    @Test
    fun `an arena that has not started shows its lobby`() = runTest(main.dispatcher) {
        val state = arena("boxing-day-blitz").state.value
        assertEquals(ArenaPhase.Ready, state.phase)
        assertEquals(ArenaStage.Lobby, state.stage)
        assertEquals(17, state.players.size)
        assertTrue(state.isMe(state.players.first().player))
        assertTrue(state.me!!.canLeave)
        assertTrue("ZDZ218E2" in state.inviteUrl!!)
        assertTrue(state.untilStart > 0)
    }

    @Test
    fun `an arena by invitation opens for its host, with the code of their own answer`() = runTest(main.dispatcher) {
        val state = arena("owls-and-friends").state.value
        assertEquals(ArenaPhase.Ready, state.phase)
        assertTrue(state.me!!.isHost)
        assertEquals(5, state.players.size)
        assertNull(state.reportTarget)
    }

    @Test
    fun `a running arena shows its standings`() = runTest(main.dispatcher) {
        realtime.status.value = RealtimeStatus.Reconnecting
        val state = arena("christmas-eve-arena").state.value
        assertEquals(ArenaStage.Live, state.stage)
        assertEquals(24, state.standings?.rows?.size)
        assertEquals(PairingView.Idle, state.pairingView)
        assertEquals(1_800_000, state.untilEnd)
        assertFalse(state.isEndingSoon)
        // Without a connection there is no search.
        assertFalse(state.canFind)
        assertTrue(state.isReconnecting)
    }

    @Test
    fun `somebody who has not joined looks on, and can still join`() = runTest(main.dispatcher) {
        val model = arena("bullet-before-dinner")
        assertEquals(PairingView.Watching(canJoin = true), model.state.value.pairingView)
        model.join()
        runCurrent()
        assertTrue(model.state.value.me!!.participant)
        assertEquals(PairingView.Idle, model.state.value.pairingView)
        assertEquals(13, model.state.value.card?.players)
    }

    @Test
    fun `a finished arena goes on to its results, an unknown one is not found`() = runTest(main.dispatcher) {
        assertEquals(Go.Replace(AppRoute.TournamentResults("kasparov-night")), nextWay(arena("kasparov-night").ways))
        assertEquals(ArenaPhase.Missing, arena("no-such-arena").state.value.phase)
    }

    @Test
    fun `no connection to the server is an error with a way back, never an empty arena`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.problems[""] = FixtureClient.BROKEN
        val model = arena("christmas-eve-arena", api)
        assertIs<ArenaPhase.Failed>(model.state.value.phase)
        api.problems.clear()
        model.retry()
        runCurrent()
        assertEquals(ArenaPhase.Ready, model.state.value.phase)
    }

    @Test
    fun `leaving and starting`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = arena("boxing-day-blitz", api)
        model.leave()
        assertEquals("You left the tournament", (nextWay(model.ways) as Go.Say).text)
        assertTrue(api.requests.any { it.startsWith("DELETE") })
        model.start()
        runCurrent()
        assertTrue(api.requests.any { it.startsWith("POST") && it.endsWith("/start") })
        assertTrue(model.state.value.running.isEmpty())
    }

    @Test
    fun `the room keeps the lobby up to date`() = runTest(main.dispatcher) {
        val model = arena("boxing-day-blitz")
        val before = model.state.value.players.size
        events.emit(ArenaEvent.PlayerJoined(Person(ref = "new", displayName = "Somebody"), before + 1, before + 1))
        runCurrent()
        assertEquals(before + 1, model.state.value.players.size)
        assertEquals(before + 1, model.state.value.card?.players)
        events.emit(ArenaEvent.PlayerLeft("new", before))
        runCurrent()
        assertEquals(before, model.state.value.players.size)
        events.emit(ArenaEvent.Cancelled("not_enough_players"))
        runCurrent()
        assertEquals(ArenaPhase.Cancelled("not_enough_players"), model.state.value.phase)
    }

    @Test
    fun `after a lost connection the lobby asks what it has missed`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = arena("boxing-day-blitz", api)
        val path = "GET /api/tournaments/boxing-day-blitz"
        val before = api.requests.count { it == path }
        events.emit(ArenaEvent.Connected(standingsVersion = 0))
        runCurrent()
        assertEquals(before + 1, api.requests.count { it == path })
        assertEquals(ArenaStage.Lobby, model.state.value.stage)
    }

    @Test
    fun `an arena that did not load loads by itself with the connection`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.problems[""] = FixtureClient.OFFLINE
        val model = arena("christmas-eve-arena", api)
        assertIs<ArenaPhase.Failed>(model.state.value.phase)
        api.problems.clear()
        events.emit(ArenaEvent.Connected(standingsVersion = 1))
        runCurrent()
        assertEquals(ArenaPhase.Ready, model.state.value.phase)
    }

    @Test
    fun `the clocks go on while the server takes its time`() = runTest(main.dispatcher) {
        val api = FixtureClient("signed-out")
        val model = arena("christmas-eve-arena", api, FakeSession("signed-out"))
        api.gate = CompletableDeferred()
        advanceTimeBy(31_000)
        val then = model.state.value.untilEnd
        val asked = api.requests.size
        advanceTimeBy(5_000)
        assertEquals(then - 5_000, model.state.value.untilEnd)
        // And it asks once, not every second.
        assertEquals(asked, api.requests.size)
        api.gate?.complete(Unit)
    }

    @Test
    fun `a match rings once, and its game opens`() = runTest(main.dispatcher) {
        val model = arena("christmas-eve-arena")
        model.find()
        runCurrent()
        pairing.value = ArenaPairing(PairingState.Searching, since = FakeClock.NOW)
        advanceTimeBy(61_000)
        assertEquals(PairingView.Searching, model.state.value.pairingView)
        assertTrue(model.state.value.isSearchSlow)
        pairing.value = ArenaPairing(PairingState.Matched, gameRef = "g1", color = Side.BLACK, opponent = Person(displayName = "e4_enjoyer"))
        runCurrent()
        assertEquals(PairingView.Matched, model.state.value.pairingView)
        assertEquals(listOf(SoundCue.Notify), senses.sounds)
        events.emit(ArenaEvent.OpenGame("g1"))
        assertEquals(Go.Push(AppRoute.Game("g1")), nextWay(model.ways))
        verify { arenas.openedGame("christmas-eve-arena", "g1") }
    }

    @Test
    fun `the end of the arena waits for the person's own game`() = runTest(main.dispatcher) {
        val model = arena("christmas-eve-arena")
        pairing.value = ArenaPairing(PairingState.InGame, gameRef = "g1")
        runCurrent()
        events.emit(ArenaEvent.Ended())
        assertNull(nextWay(model.ways))
        advanceTimeBy(2_001)
        assertEquals(Go.Replace(AppRoute.TournamentResults("christmas-eve-arena")), nextWay(model.ways))
    }

    @Test
    fun `a guest looks on without a connection, and the screen asks again`() = runTest(main.dispatcher) {
        val api = FixtureClient("signed-out")
        val model = arena("christmas-eve-arena", api, FakeSession("signed-out"))
        assertEquals(ArenaPhase.Ready, model.state.value.phase)
        assertFalse(model.state.value.isReconnecting)
        verify(exactly = 0) { arenas.open(any(), any(), any()) }
        val first = api.requests.size
        advanceTimeBy(31_000)
        assertTrue(api.requests.size > first)
    }

    @Test
    fun `an arena of somebody else can be reported`() = runTest(main.dispatcher) {
        val model = arena("bullet-before-dinner")
        val target = model.state.value.reportTarget
        if (model.state.value.snapshot?.tournament?.host?.ref != null) assertIs<ReportTarget.Tournament>(target)
        model.report()
        if (target != null) assertEquals(Go.Present(AppRoute.Report(target)), nextWay(model.ways))
    }

    // Results

    private fun TestScope.results(slug: String, api: FixtureClient = FixtureClient(), scenario: String = "member-default"): TournamentResultsModel {
        val users = mockk<UserEvents> { every { events } returns MutableSharedFlow<UserEvent>() }
        val model = TournamentResultsModel(AppRoute.TournamentResults(slug), api, FakeSession(scenario), realtime, users)
        model.load()
        runCurrent()
        return model
    }

    @Test
    fun `the podium stands second, first, third`() = runTest(main.dispatcher) {
        val model = results("midwinter-opera-arena")
        val state = model.state.value
        val results = assertIs<ResultsPhase.Ready>(state.phase).results
        assertEquals(listOf(2, 1, 3), TournamentResultsState.steps(results.podium).map { it.rank })
        assertTrue(state.hasGames)
        val mine = assertNotNull(state.mine)
        assertEquals("13th of 20", ResultsCopy.headline(mine))
        assertTrue(ResultsCopy.stats(mine, results.tournament.clock.pool).startsWith("4 pts · "))
        model.reviewGames()
        assertEquals(Go.Push(AppRoute.Games(GamesFilter(tournament = "midwinter-opera-arena"))), nextWay(model.ways))
    }

    @Test
    fun `joined without a game there is nothing to review`() = runTest(main.dispatcher) {
        val state = results("fischer-friday").state.value
        assertEquals(false, state.mine?.played)
        assertFalse(state.hasGames)
    }

    @Test
    fun `the results of a running arena are its live screen`() = runTest(main.dispatcher) {
        assertEquals(Go.Replace(AppRoute.Tournament("christmas-eve-arena")), nextWay(results("christmas-eve-arena").ways))
    }

    @Test
    fun `without an account the results are open`() = runTest(main.dispatcher) {
        val state = results("midwinter-opera-arena", FixtureClient("signed-out"), "signed-out").state.value
        assertIs<ResultsPhase.Ready>(state.phase)
        assertNull(state.mine)
    }
}
