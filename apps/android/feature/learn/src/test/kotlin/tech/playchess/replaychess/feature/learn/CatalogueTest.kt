@file:OptIn(ExperimentalCoroutinesApi::class)

package tech.playchess.replaychess.feature.learn

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEra
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.feature.learn.guides.LegendsGuideViewModel
import tech.playchess.replaychess.feature.learn.guides.OpeningsGuideViewModel
import tech.playchess.replaychess.feature.learn.legends.LegendViewModel
import tech.playchess.replaychess.feature.learn.legends.LegendsViewModel
import tech.playchess.replaychess.feature.learn.positions.PositionState
import tech.playchess.replaychess.feature.learn.positions.PositionViewModel
import tech.playchess.replaychess.feature.learn.positions.PositionsViewModel
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Legends, their positions and the guides. */
class CatalogueTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val status = FakeStatus()
    private val analytics = FakeAnalytics()
    private val senses = FakeSenses()
    private var session = FakeSession.of("member-default")

    private fun legends(start: LearnSection.Legends = LearnSection.Legends()) = LegendsViewModel(start, api, session, status, analytics)
    private fun legend(slug: String = "paul-morphy") = LegendViewModel(slug, api, session, status, analytics)
    private fun positions(start: LearnSection.Positions = LearnSection.Positions()) =
        PositionsViewModel(start, api, session, status, FakeClock(), senses, analytics)
    private fun position(slug: String = "kasparov-topalov-1999") = PositionViewModel(slug, api, session, status, FakeClock(), analytics)

    private fun TestScope.settle() {
        Snapshot.sendApplyNotifications()
        advanceUntilIdle()
    }

    @Test
    fun `the legends come, and a search and an era narrow them`() = runTest {
        val model = legends()
        settle()
        assertEquals(12, model.state.value.shown.size)
        assertEquals(EraKey.entries.filter { it != EraKey.Unknown }.toSet(), model.state.value.eras.toSet())

        model.query.setTextAndPlaceCursorAtEnd("capa")
        settle()
        assertEquals(listOf("jose-raul-capablanca"), model.state.value.shown.map { it.slug })

        model.pick(EraKey.Romantic)
        settle()
        assertEquals(emptyList(), model.state.value.shown)
        assertEquals("No legend matches “capa”", model.state.value.noMatchTitle)

        model.clear()
        settle()
        assertEquals(12, model.state.value.shown.size)
        assertEquals("legends_filtered", analytics.names.first { it != "legend_catalogue_viewed" })
    }

    @Test
    fun `a link can choose the era and the words`() = runTest {
        val model = legends(LearnSection.Legends("morphy", LegendEra.Romantic))
        settle()
        assertEquals(listOf("paul-morphy"), model.state.value.shown.map { it.slug })
    }

    @Test
    fun `the copy on the phone shows at once and stays when the network is away`() = runTest {
        api.keeps = true
        api.problem = FakeApi.OFFLINE
        val model = legends()
        settle()
        assertEquals(12, model.state.value.shown.size)
        assertTrue(model.state.value.page.isOffline)

        api.problem = null
        status.online.value = false
        runCurrent()
        status.online.value = true
        settle()
        assertFalse(model.state.value.page.isOffline)
    }

    @Test
    fun `without a copy the problem is the page, and trying again helps`() = runTest {
        api.problem = FakeApi.BROKEN
        val model = legends()
        settle()
        assertNull(model.state.value.page.value)
        assertNotNull(model.state.value.page.error)

        api.problem = null
        model.refresh()
        settle()
        assertEquals(12, model.state.value.shown.size)
        assertNull(model.state.value.page.error)
    }

    @Test
    fun `nothing is asked before it is known who is there`() = runTest {
        session = FakeSession(SessionState.Loading)
        val model = legends()
        settle()
        assertEquals(emptyList(), api.paths)

        session.state.value = SessionState.SignedOut
        settle()
        assertEquals(12, model.state.value.shown.size)
        assertEquals(1, api.paths.size)
    }

    @Test
    fun `a member sees how far the lessons of a legend are`() = runTest {
        val model = legend()
        settle()
        val state = model.state.value
        assertEquals("Play as Morphy", state.playLabel)
        assertEquals("Lessons with Morphy\u00A0· 0\u00A0of\u00A01", state.lessonsLabel)
        assertEquals("morphy-opera-game", state.nextLesson)
        assertEquals("opera-game", state.playSlug)
        assertTrue(api.paths.any { it.startsWith("/api/learn/progress") })
    }

    @Test
    fun `a guest reads a legend and is not asked for progress`() = runTest {
        session = FakeSession(SessionState.SignedOut)
        val model = legend()
        settle()
        assertEquals("Sign In to Play", model.state.value.playLabel)
        assertEquals("Lessons with Morphy", model.state.value.lessonsLabel)
        assertTrue(api.paths.none { it.startsWith("/api/learn/progress") })
    }

    @Test
    fun `a living legend is never named on a button`() = runTest {
        val model = legend("garry-kasparov")
        settle()
        assertEquals("Play This Position", model.state.value.playLabel)
    }

    @Test
    fun `the progress goes with the membership`() = runTest {
        val model = legend()
        settle()
        assertNotNull(model.state.value.progress)
        session.state.value = FakeSession.state("lapsed")
        settle()
        assertNull(model.state.value.progress)
        assertEquals("Renew to Play", model.state.value.playLabel)
        session.state.value = FakeSession.state("member-default")
        settle()
        assertNotNull(model.state.value.progress)
    }

    @Test
    fun `without a network a page says so, although nothing failed`() = runTest {
        val model = position()
        settle()
        status.online.value = false
        settle()
        assertTrue(model.state.value.page.isOffline)
        assertEquals("Connect to Start a Game", model.state.value.playLabel)
        status.online.value = true
        settle()
        assertFalse(model.state.value.page.isOffline)
    }

    @Test
    fun `an old link says that the legend is not there`() = runTest {
        val model = legend("nobody")
        settle()
        assertTrue(model.state.value.page.isMissing)
    }

    @Test
    fun `failed progress leaves the page alone`() = runTest {
        api.problems["/api/learn/progress"] = FakeApi.BROKEN
        val model = legend()
        settle()
        assertEquals("Lessons with Morphy", model.state.value.lessonsLabel)
        assertNull(model.state.value.page.error)
    }

    @Test
    fun `the first position is chosen until the person chooses another`() = runTest {
        val model = positions()
        settle()
        assertEquals(5, model.state.value.shown.size)
        assertEquals(model.state.value.shown.first(), model.state.value.selected)

        model.choose("topalov-shirov-1998")
        settle()
        assertEquals("topalov-shirov-1998", model.state.value.selected?.slug)
        assertEquals(listOf(HapticCue.ValueStep), senses.haptics)

        // The filter takes the chosen one away: the first of the rest is on the board.
        model.toggle("sacrifice")
        settle()
        assertEquals("Filter · 1", model.state.value.filterLabel)
        assertTrue(model.state.value.shown.all { "sacrifice" in it.themes })
        assertEquals(model.state.value.shown.first(), model.state.value.selected)

        model.clearThemes()
        settle()
        assertEquals("topalov-shirov-1998", model.state.value.selected?.slug)
    }

    @Test
    fun `the themes of the filter are counted, the most common first`() = runTest {
        val model = positions()
        settle()
        val chips = model.state.value.chips
        assertEquals(chips.sortedByDescending { it.count }.map { it.count }, chips.map { it.count })
        assertEquals(chips.size, chips.distinctBy { it.key }.size)
    }

    @Test
    fun `a position that opens later is not there yet`() = runTest {
        val model = positions()
        settle()
        val page = model.state.value.page
        val later = page.copy(value = page.value!!.map { if (it.slug == "opera-game") it.copy(availableFrom = "2027-01-04T00:00:00.000Z") else it })
        assertEquals(4, model.state.value.copy(page = later).available.size)
    }

    @Test
    fun `the button under the positions says what stands in the way`() = runTest {
        val model = positions()
        settle()
        val state = model.state.value
        assertEquals("Play vs Bot", state.playLabel)
        assertEquals("Connect to Start a Game", state.copy(page = state.page.copy(error = FakeApi.OFFLINE)).playLabel)
        assertNull(state.copy(viewer = state.viewer.copy(showsPractice = false)).playLabel)
    }

    @Test
    fun `a position names the seats, the event and the person's side`() = runTest {
        val model = position()
        settle()
        val position = assertNotNull(model.state.value.page.value)
        assertEquals("as Topalov · Black", PositionState.seat(position, position.heroSide.opposite))
        assertEquals("Kasparov’s Immortal", PositionState.title(position))
        assertEquals("Topalov vs Shirov", PositionState.title(position.copy(title = null, white = "Topalov", black = "Shirov")))
        assertTrue(PositionState.blurb(position).endsWith("You play White from here."))
        assertEquals("Round 4", PositionState.round("4"))
        assertEquals("Round 4", PositionState.round("Round 4"))
        assertEquals("Play This Position", model.state.value.playLabel)
    }

    @Test
    fun `the guide names the legends of an era and the lessons to begin with`() = runTest {
        val model = LegendsGuideViewModel(api, session, status, analytics)
        settle()
        val state = model.state.value
        assertEquals(12, state.legends.value?.size)
        assertEquals(3, state.lessons.value?.lessons?.size)
        assertTrue("guide_viewed" in analytics.names)
    }

    @Test
    fun `the openings guide has a real line to drill`() = runTest {
        val model = OpeningsGuideViewModel(api, session, status, analytics)
        settle()
        assertEquals("Italian Game", model.opening.value.value?.name)
        assertFalse(model.opening.value.isUnreachable)
        status.online.value = false
        settle()
        assertTrue(model.opening.value.isUnreachable)
    }

    @Test
    fun `a slow answer never takes a page away`() = runTest {
        val model = legends()
        settle()
        api.problem = ApiError(ApiErrorCode.TIMEOUT)
        model.refresh()
        settle()
        assertEquals(12, model.state.value.shown.size)
    }
}
