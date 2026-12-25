package tech.playchess.replaychess.feature.play

import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.realtime.queue.OnlineQueue
import tech.playchess.replaychess.core.realtime.queue.QueueMatch
import tech.playchess.replaychess.core.realtime.queue.QueueModel
import tech.playchess.replaychess.core.realtime.queue.QueueOpponent
import tech.playchess.replaychess.core.realtime.queue.QueueSearch
import tech.playchess.replaychess.core.realtime.queue.QueueSession
import tech.playchess.replaychess.core.realtime.queue.QueueSignal
import tech.playchess.replaychess.core.realtime.queue.QueueState
import tech.playchess.replaychess.core.realtime.queue.botGame
import tech.playchess.replaychess.feature.play.queue.QueueScreenModel
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakeSenses
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.Fixtures
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.MainRule
import tech.playchess.replaychess.feature.testing.personOf

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class QueueTest {
    @get:Rule
    val main = MainRule()

    private val model = MutableStateFlow(QueueModel())
    private val signals = MutableSharedFlow<QueueSignal>(extraBufferCapacity = 8)
    private val running = mockk<QueueSession>(relaxed = true) {
        every { model } returns this@QueueTest.model
        every { signals } returns this@QueueTest.signals
    }
    private val queue = mockk<OnlineQueue> { every { search(any(), any(), any()) } returns running }
    private val senses = FakeSenses()
    private val route = AppRoute.Queue(ClockPreset.Blitz5Plus3, color = ColorChoice.Random)

    private fun TestScope.screen(api: FixtureClient = FixtureClient(), session: FakeSession = FakeSession()) =
        QueueScreenModel(route, queue, api, session, FakeClock { testScheduler.currentTime }, senses, senses).also { runCurrent() }

    @Test
    fun `the search begins with the rating and the position of the hub that was open`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        api.kept = Fixtures("member-default")
        val screen = screen(api)
        val hub = assertNotNull(screen.state.value.hub)
        verify(exactly = 1) { queue.search(QueueSearch(route), assertNotNull(hub.ratings.blitz).rating, hub.pod?.slug) }
    }

    @Test
    fun `a link that starts the app shows the person as soon as they are known`() = runTest(main.dispatcher) {
        val session = FakeSession(SessionState.Loading)
        val screen = screen(session = session)
        assertNull(screen.state.value.me)
        session.state.value = personOf("member-default")
        runCurrent()
        assertNotNull(screen.state.value.me)
    }

    @Test
    fun `a match rings once, and Back opens its game`() = runTest(main.dispatcher) {
        val screen = screen()
        val match = QueueMatch("g1", Side.BLACK, QueueOpponent("r2"), "3+0", startsAt = FakeClock.NOW + 5_000, serverNow = FakeClock.NOW)
        val matched = QueueModel(state = QueueState.Matched, match = QueueModel.Match(match, offset = 0, receivedAt = FakeClock.NOW))
        model.value = matched
        runCurrent()
        model.value = matched.copy(restarting = true)
        runCurrent()
        assertEquals(listOf(SoundCue.Notify), senses.sounds)
        assertEquals(ClockPreset.Blitz3, screen.state.value.clock)
        screen.back()
        verify { running.goToBoard() }
        signals.emit(QueueSignal.OpenGame("g1"))
        assertEquals(Go.Replace(AppRoute.Game("g1")), nextWay(screen.ways))
    }

    @Test
    fun `Back while searching cancels, and leaves when the queue has let go`() = runTest(main.dispatcher) {
        val screen = screen()
        model.value = QueueModel(state = QueueState.Searching)
        runCurrent()
        screen.back()
        verify(exactly = 1) { running.cancel() }
        model.value = QueueModel(state = QueueState.Cancelling)
        runCurrent()
        screen.back()
        verify(exactly = 1) { running.cancel() }
        assertNull(nextWay(screen.ways))
        signals.emit(QueueSignal.Left)
        assertEquals(Go.Back, nextWay(screen.ways))
    }

    @Test
    fun `a bot game whose answer got lost is asked for again, not made twice`() = runTest(main.dispatcher) {
        val api = FixtureClient()
        val screen = screen(api)
        api.problems["/api/games"] = ApiError(ApiErrorCode.NETWORK)
        val white = QueueSearch(route.copy(color = ColorChoice.White)).botGame(1200, null)
        signals.emit(QueueSignal.CreateBotGame(white))
        runCurrent()
        val first = api.bodyOf("/api/games")
        verify { running.botGameFailed(ApiErrorCode.NETWORK, null) }
        api.problems.clear()
        // The session draws the colour again.
        signals.emit(QueueSignal.CreateBotGame(QueueSearch(route.copy(color = ColorChoice.Black)).botGame(1200, null)))
        assertIs<AppRoute.Game>(assertIs<Go.Replace>(nextWay(screen.ways)).route)
        assertEquals(first, api.bodyOf("/api/games"))
        assertEquals(1, api.keysOf("/api/games").distinct().size)
    }

    @Test
    fun `without a membership the queue leads to the paywall`() = runTest(main.dispatcher) {
        val screen = screen(session = FakeSession("lapsed"))
        signals.emit(QueueSignal.NotMember)
        assertEquals(Go.Back, nextWay(screen.ways))
        assertIs<Go.Paywall>(nextWay(screen.ways))
    }
}
