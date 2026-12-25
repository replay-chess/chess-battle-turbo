package tech.playchess.replaychess.feature.tournaments

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakeSenses
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.Fixtures
import tech.playchess.replaychess.feature.testing.MainRule
import tech.playchess.replaychess.feature.testing.ORIGIN
import tech.playchess.replaychess.feature.testing.personOf
import tech.playchess.replaychess.feature.tournaments.join.JoinAction
import tech.playchess.replaychess.feature.tournaments.join.JoinEntry
import tech.playchess.replaychess.feature.tournaments.join.JoinPhase
import tech.playchess.replaychess.feature.tournaments.join.JoinState
import tech.playchess.replaychess.feature.tournaments.join.TournamentJoinModel
import tech.playchess.replaychess.feature.tournaments.list.ArenaAction
import tech.playchess.replaychess.feature.tournaments.list.TournamentListModel
import tech.playchess.replaychess.feature.tournaments.support.ArenaJoining
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.JoinIntent
import tech.playchess.replaychess.feature.tournaments.support.Ways

/** The next way a view model sends its screen; null when it sends none. */
@OptIn(ExperimentalCoroutinesApi::class)
internal fun TestScope.nextWay(ways: Ways): Go? {
    val next = backgroundScope.async { ways.flow.first() }
    runCurrent()
    return if (next.isCompleted) next.getCompleted() else null.also { next.cancel() }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ListAndJoinTest {
    @get:Rule
    val main = MainRule()

    private val intent = JoinIntent()

    private fun TestScope.list(api: FixtureClient = FixtureClient(), route: AppRoute.Tournaments = AppRoute.Tournaments(), scenario: String = "member-default") =
        TournamentListModel(route, api, FakeSession(scenario), FakeClock { testScheduler.currentTime }, RouteParser(ORIGIN))

    private fun TestScope.join(
        entry: JoinEntry,
        api: FixtureClient = FixtureClient(),
        session: FakeSession = FakeSession(),
    ): TournamentJoinModel {
        val clock = FakeClock { testScheduler.currentTime }
        val model = TournamentJoinModel(entry, api, session, clock, ArenaJoining(api, session, intent, FakeSenses()))
        backgroundScope.launch { model.run() }
        runCurrent()
        return model
    }

    // The list

    @Test
    fun `the live tab opens first while something is live`() = runTest(main.dispatcher) {
        val model = list()
        model.load()
        runCurrent()
        val state = model.state.value
        assertEquals(TournamentListTab.Live, state.tab)
        assertEquals(4, state.count(TournamentListTab.Upcoming))
        val open = assertNotNull(state.open)
        assertEquals("christmas-eve-arena", open.slug)
        assertEquals(ArenaAction.EnterArena, state.action(open))
        model.open(open)
        assertEquals(Go.Push(AppRoute.Tournament("christmas-eve-arena")), nextWay(model.ways))
        model.watchTopBoard(open)
        assertEquals(Go.Push(AppRoute.Tournament("christmas-eve-arena", ArenaView.Board)), nextWay(model.ways))
    }

    @Test
    fun `a long list comes in pages`() = runTest(main.dispatcher) {
        val model = list(FixtureClient("heavy-user"), AppRoute.Tournaments(TournamentListTab.Upcoming), "heavy-user")
        model.load()
        runCurrent()
        assertNotNull(model.state.value.page?.cursor)
        model.loadMore()
        model.loadMore()
        runCurrent()
        val rows = model.state.value.rows
        assertTrue(rows.size >= 28)
        assertEquals(rows.size, rows.distinctBy { it.slug }.size)
        assertNull(model.state.value.page?.cursor)
    }

    @Test
    fun `what the button of a row does`() = runTest(main.dispatcher) {
        val model = list(route = AppRoute.Tournaments(TournamentListTab.Upcoming))
        model.load()
        runCurrent()
        val actions = model.state.value.let { state -> state.rows.associate { it.slug to state.action(it) } }
        assertEquals(ArenaAction.OpenLobby, actions["immortal-game-night"])
        assertEquals(ArenaAction.OpenLobby, actions["boxing-day-blitz"])
        assertEquals(ArenaAction.Join, actions["endgame-evening"])
        model.choose(TournamentListTab.Finished)
        runCurrent()
        val state = model.state.value
        assertEquals("midwinter-opera-arena", state.open?.slug)
        assertEquals(ArenaAction.SeeResults, state.action(state.open!!))
    }

    @Test
    fun `a list that does not load says so, and tries again`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.problems[""] = FixtureClient.BROKEN
        val model = list(api)
        model.load()
        runCurrent()
        assertEquals(500, model.state.value.failure?.status)
        assertNull(model.state.value.page)
        api.problems.clear()
        model.retry()
        runCurrent()
        assertNull(model.state.value.failure)
        assertEquals("christmas-eve-arena", model.state.value.open?.slug)
    }

    @Test
    fun `without a network the kept list stands, and says that it is old`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.kept = Fixtures("member-default")
        api.problems[""] = FixtureClient.OFFLINE
        val model = list(api)
        model.load()
        runCurrent()
        val state = model.state.value
        assertEquals(TournamentListTab.Live, state.tab)
        assertTrue(state.isStale)
        assertTrue(state.rows.isNotEmpty())
    }

    @Test
    fun `a list that is half a minute old loads again`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = list(api)
        model.load()
        runCurrent()
        val lists = { api.requests.count { it.startsWith("GET /api/tournaments?") } }
        val first = lists()
        model.load()
        runCurrent()
        assertEquals(first, lists())
        advanceTimeBy(30_001)
        model.load()
        runCurrent()
        assertTrue(lists() > first)
    }

    @Test
    fun `the marks belong to the person who is signed in`() = runTest(main.dispatcher) {
        val session = FakeSession()
        val model = TournamentListModel(AppRoute.Tournaments(TournamentListTab.Upcoming), FixtureClient(), session, FakeClock(), RouteParser(ORIGIN))
        model.load()
        runCurrent()
        assertTrue(model.state.value.rows.any { it.isMine })
        session.state.value = SessionState.SignedOut
        runCurrent()
        assertTrue(model.state.value.rows.none { it.isMine })
        session.state.value = personOf("member-default")
        runCurrent()
        assertTrue(model.state.value.rows.any { it.isMine })
    }

    @Test
    fun `without a network the list does not ask again and again when a phase changes`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = list(api, AppRoute.Tournaments(TournamentListTab.Upcoming))
        model.load()
        runCurrent()
        api.problems[""] = FixtureClient.OFFLINE
        val before = api.requests.size
        val then = model.state.value.now
        val following = backgroundScope.launch { model.followPhases() }
        advanceTimeBy(12 * 3_600_000)
        runCurrent()
        assertTrue(following.isCompleted)
        assertTrue(model.state.value.now > then)
        assertTrue(api.requests.size - before in 1..3)
        assertTrue(model.state.value.isStale)
    }

    @Test
    fun `Try Again asks even when the list is young`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val model = list(api)
        model.load()
        runCurrent()
        api.problems[""] = FixtureClient.OFFLINE
        model.reload()
        assertTrue(model.state.value.isStale)
        api.problems.clear()
        val before = api.requests.size
        model.retry()
        runCurrent()
        assertTrue(api.requests.size > before)
        assertFalse(model.state.value.isStale)
    }

    @Test
    fun `an invite link opens its card`() = runTest(main.dispatcher) {
        val model = list()
        assertNull(model.inviteRoute("hello there"))
        assertEquals(AppRoute.TournamentInvite("WESAEJ5Y"), model.inviteRoute("wesaej5y"))
    }

    // The invitation

    @Test
    fun `an invitation to an open arena is accepted`() = runTest(main.dispatcher) {
        val model = join(JoinEntry.Invite("JB9N6C1V", null))
        assertEquals(JoinState.Open, model.state.value.join)
        assertEquals("vera_b", model.state.value.inviter?.displayName)
        assertEquals("Join Tournament", model.state.value.button)
        model.act()
        runCurrent()
        assertEquals(JoinState.Joined, model.state.value.join)
        assertEquals(JoinAction.OpenLobby, model.state.value.action)
        assertEquals(8, model.state.value.card?.players)
        model.act()
        assertEquals(Go.Replace(AppRoute.Tournament("endgame-evening")), nextWay(model.ways))
    }

    @Test
    fun `the states of an invitation`() = runTest(main.dispatcher) {
        val states = mapOf(
            "GBGG9CJ4" to JoinState.LateEntry,
            "53RJVAQ2" to JoinState.Finished,
            "ZDZ218E2" to JoinState.Joined,
            "0QCFGXHW" to JoinState.Joined,
        )
        for ((code, state) in states) {
            val model = join(JoinEntry.Invite(code, null))
            assertEquals(state, model.state.value.join, code)
            assertNotNull(model.state.value.notice, code)
        }
    }

    @Test
    fun `a wrong code leads nowhere, no network is an error`() = runTest(main.dispatcher) {
        assertEquals(JoinPhase.Missing, join(JoinEntry.Invite("ZZZZZZZZ", null)).state.value.phase)
        val api = FixtureClient()
        api.problems[""] = FixtureClient.OFFLINE
        val model = join(JoinEntry.Invite("JB9N6C1V", null), api)
        assertIs<JoinPhase.Failed>(model.state.value.phase)
        api.problems.clear()
        model.retry()
        runCurrent()
        assertIs<JoinPhase.Ready>(model.state.value.phase)
    }

    @Test
    fun `without an account the arena stays readable, and the join goes on after the sign-in`() = runTest(main.dispatcher) {
        val session = FakeSession("signed-out")
        val model = join(JoinEntry.Invite("JB9N6C1V", null), FixtureClient("signed-out"), session)
        assertIs<JoinPhase.Ready>(model.state.value.phase)
        assertEquals("Sign In to Join", model.state.value.button)
        model.act()
        assertEquals(Go.Push(AppRoute.SignIn(returnTo = "/t/endgame-evening/join?c=JB9N6C1V")), nextWay(model.ways))
        // Back from the sign-in, on a new screen.
        val api = FixtureClient()
        val after = join(JoinEntry.Arena("endgame-evening", "JB9N6C1V", null), api)
        assertTrue(api.requests.any { it.startsWith("POST") })
        assertEquals(JoinState.Joined, after.state.value.join)
    }

    @Test
    fun `without a membership it leads to the membership, and joins when there is one`() = runTest(main.dispatcher) {
        val session = FakeSession("lapsed")
        val api = FixtureClient()
        val model = join(JoinEntry.Invite("JB9N6C1V", null), api, session)
        assertEquals("Renew to Join", model.state.value.button)
        assertNotNull(model.state.value.gateNote)
        model.act()
        assertIs<Go.Paywall>(nextWay(model.ways))
        assertTrue(api.requests.none { it.startsWith("POST") })
        session.state.value = personOf("member-default")
        runCurrent()
        assertEquals(JoinState.Joined, model.state.value.join)
    }
}
