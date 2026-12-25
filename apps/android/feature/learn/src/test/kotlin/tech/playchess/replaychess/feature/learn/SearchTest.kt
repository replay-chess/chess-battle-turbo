@file:OptIn(ExperimentalCoroutinesApi::class)

package tech.playchess.replaychess.feature.learn

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.data.model.SearchKind
import tech.playchess.replaychess.core.data.model.SearchResult
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.feature.learn.search.SearchPage
import tech.playchess.replaychess.feature.learn.search.SearchState
import tech.playchess.replaychess.feature.learn.search.SearchViewModel
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SearchTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val status = FakeStatus()
    private var session = FakeSession.of("member-default")

    private fun search(start: String? = null) = SearchViewModel(start, api, session, status, FakeAnalytics())

    private fun TestScope.settle() {
        Snapshot.sendApplyNotifications()
        advanceUntilIdle()
    }

    private fun TestScope.type(model: SearchViewModel, text: String) {
        model.query.setTextAndPlaceCursorAtEnd(text)
        settle()
    }

    @Test
    fun `the popular pages until there are two letters`() = runTest {
        val model = search()
        settle()
        type(model, "m")
        assertEquals(SearchState.Content.Popular, model.state.value.content)
        assertEquals(emptyList(), api.paths)
    }

    @Test
    fun `a member finds legends, positions and the own games`() = runTest {
        val model = search("morphy")
        settle()
        val content = assertIs<SearchState.Content.Results>(model.state.value.content)
        assertTrue(content.hits.map { it.type }.containsAll(listOf(SearchKind.Legend, SearchKind.Position, SearchKind.Game)))
        assertTrue(api.paths.any { it.startsWith("/api/me/search") })
        assertEquals("${content.count} results", model.state.value.announcement)
    }

    @Test
    fun `a guest searches the public catalogue and no players`() = runTest {
        session = FakeSession.of("signed-out")
        val model = search("morphy")
        settle()
        assertIs<SearchState.Content.Results>(model.state.value.content)
        assertEquals(1, api.paths.size)
        assertTrue(api.paths.single().startsWith("/api/search"))
    }

    @Test
    fun `players are an extra`() = runTest {
        api.problems["/players/"] = FakeApi.BROKEN
        val model = search("morphy")
        settle()
        assertIs<SearchState.Content.Results>(model.state.value.content)
    }

    @Test
    fun `the same words are not asked twice`() = runTest {
        val model = search("morphy")
        settle()
        val asked = api.paths.size
        type(model, "")
        type(model, "Morphy")
        assertEquals(asked, api.paths.size)
        assertIs<SearchState.Content.Results>(model.state.value.content)
    }

    @Test
    fun `only the last words are asked`() = runTest {
        val model = search()
        settle()
        for (text in listOf("mo", "mor", "morphy")) {
            model.query.setTextAndPlaceCursorAtEnd(text)
            Snapshot.sendApplyNotifications()
            advanceTimeBy(60)
        }
        runCurrent()
        assertTrue(model.state.value.isSearching)
        settle()
        assertTrue(api.paths.all { "morphy" in it })
    }

    @Test
    fun `offline, then again`() = runTest {
        api.problem = FakeApi.OFFLINE
        val model = search("morphy")
        settle()
        assertEquals(SearchState.Content.Failed(isOffline = true), model.state.value.content)
        api.problem = null
        model.retry()
        settle()
        assertIs<SearchState.Content.Results>(model.state.value.content)
    }

    @Test
    fun `the connection comes back and the search with it`() = runTest {
        status.online.value = false
        api.problem = FakeApi.OFFLINE
        val model = search("morphy")
        settle()
        assertEquals(SearchState.Content.Failed(isOffline = true), model.state.value.content)
        api.problem = null
        status.online.value = true
        settle()
        assertIs<SearchState.Content.Results>(model.state.value.content)
    }

    @Test
    fun `nobody sees the games that another person found`() = runTest {
        val model = search("morphy")
        settle()
        val mine = session.state.value as SessionState.SignedIn
        val asked = api.paths.size
        session.state.value = mine.copy(me = mine.me.copy(user = mine.me.user.copy(ref = "cother")))
        settle()
        assertTrue(api.paths.size > asked, "the answer of before belongs to somebody else")
        val again = api.paths.size
        session.state.value = SessionState.SignedOut
        settle()
        assertTrue(api.paths.size > again)
        assertTrue(api.paths.last().startsWith("/api/search"))
    }

    @Test
    fun `a page that only the website has is no result`() {
        fun hit(type: SearchKind, ref: String) = SearchResult(type, ref, ref, href = "")
        assertNull(SearchPage.route(hit(SearchKind.Page, "pricing")))
        assertEquals(AppRoute.Home, SearchPage.route(hit(SearchKind.Page, "home")))
        assertEquals(AppRoute.Opening("italian-game"), SearchPage.route(hit(SearchKind.Opening, "italian-game")))
        assertEquals(AppRoute.Review("abc"), SearchPage.route(hit(SearchKind.Game, "abc")))
        assertNull(SearchPage.route(hit(SearchKind.Unknown, "x")))
    }
}
