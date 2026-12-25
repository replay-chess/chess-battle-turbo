package tech.playchess.replaychess.feature.profile

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.PlayerProfile
import tech.playchess.replaychess.core.data.model.PlayerViewer
import tech.playchess.replaychess.core.data.model.ProfileAccess
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.page.Outcome
import tech.playchess.replaychess.feature.profile.page.Page
import tech.playchess.replaychess.feature.profile.page.Part
import tech.playchess.replaychess.feature.profile.page.ProfileState
import tech.playchess.replaychess.feature.profile.page.ProfileViewModel
import tech.playchess.replaychess.feature.profile.page.Who
import tech.playchess.replaychess.feature.profile.page.value
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ProfileViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val api = FixtureApi()

    @BeforeTest fun start() = Dispatchers.setMain(dispatcher)

    @AfterTest fun stop() = Dispatchers.resetMain()

    private val config = AppConfig(
        siteOrigin = "https://site.test", socketOrigin = "", clerkPublishableKey = "", environment = "dev", versionName = "1", versionCode = 1,
        storePurchases = true,
    )

    private fun TestScope.model(who: Who, session: FakeSession = FakeSession.of(api)): ProfileViewModel {
        val model = ProfileViewModel(who, null, api, session, { _, _ -> flowOf(PlayerPresence("ref-1", online = true)) }, config, this)
        advanceUntilIdle()
        return model
    }

    private suspend fun profile(change: (PlayerProfile) -> PlayerProfile): JsonElement =
        RcJson.encodeToJsonElement(PlayerProfile.serializer(), change(api.send(PlayersApi.profile("martin_k")).data))

    private suspend fun viewer(change: (PlayerViewer) -> PlayerViewer): JsonElement =
        RcJson.encodeToJsonElement(PlayerViewer.serializer(), change(api.send(PlayersApi.viewer("martin_k")).data))

    @Test
    fun `the own profile of a member`() = runTest(dispatcher) {
        val model = model(Who.Me)
        val state = model.state.value
        assertIs<Page.Loaded>(state.page)
        assertTrue(state.isOwn && state.isSelf && state.isMember && state.showsWeakness)
        assertFalse(state.isLimited)
        assertNull(state.viewer)
        assertEquals("https://site.test/@knightowl_88", model.link)
        // The first graph comes with the page.
        assertNotNull(state.ratings[state.pool].value)
    }

    @Test
    fun `each tab loads once, and the pool changes graph and stats`() = runTest(dispatcher) {
        val model = model(Who.Me)
        model.open(ProfileTab.Stats)
        advanceUntilIdle()
        model.open(ProfileTab.Stats)
        advanceUntilIdle()
        assertEquals(1, api.sentTo("/api/me/stats").size)
        model.choosePool(TimeClass.Blitz)
        advanceUntilIdle()
        assertEquals(listOf("rapid", "blitz"), api.sentTo("/api/me/stats").map { it.query.toMap()["pool"] })
        assertNotNull(model.state.value.stats[TimeClass.Blitz].value)
    }

    @Test
    fun `a tab that failed loads when it is asked again`() = runTest(dispatcher) {
        val model = model(Who.Me)
        api.on("/api/me/milestones") { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
        model.open(ProfileTab.Milestones)
        advanceUntilIdle()
        assertEquals(Part.Failed, model.state.value.milestones)
        api.on("/api/me/milestones") { JsonObject(emptyMap()) }
        model.open(ProfileTab.Milestones)
        advanceUntilIdle()
        assertIs<Part.Loaded<*>>(model.state.value.milestones)
    }

    @Test
    fun `games come page by page without doubles`() = runTest(dispatcher) {
        val model = model(Who.Me)
        model.open(ProfileTab.Games)
        advanceUntilIdle()
        val first = model.state.value.games
        assertTrue(first.rows!!.isNotEmpty())
        if (first.cursor != null) {
            model.moreGames()
            model.moreGames()
            advanceUntilIdle()
            val rows = model.state.value.games.rows!!
            assertEquals(rows.size, rows.distinctBy { it.ref }.size)
        }
        model.list(Outcome.Wins)
        advanceUntilIdle()
        assertEquals("win", api.sentTo("/api/me/games").last().query.toMap()["result"])
    }

    @Test
    fun `another player can be challenged, blocked and unblocked`() = runTest(dispatcher) {
        val model = model(Who.Named("martin_k"))
        assertTrue(model.state.value.canChallenge)
        var worked: Boolean? = null
        model.block(true) { worked = it }
        // At once, before the server answers.
        assertTrue(model.state.value.isBlocked && model.state.value.blocking)
        assertFalse(model.state.value.canChallenge)
        advanceUntilIdle()
        assertEquals(true, worked)
        assertEquals(1, api.sentTo("/api/me/blocks").size)
    }

    @Test
    fun `a refused block goes back`() = runTest(dispatcher) {
        val model = model(Who.Named("martin_k"))
        api.on("/api/me/blocks") { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
        var worked: Boolean? = null
        model.block(true) { worked = it }
        advanceUntilIdle()
        assertEquals(false, worked)
        assertFalse(model.state.value.isBlocked)
    }

    @Test
    fun `a player who blocked me looks like a private one`() = runTest(dispatcher) {
        val limited = viewer { it.copy(canChallenge = false, access = ProfileAccess.Limited, h2h = null) }
        api.on("/api/players/martin_k/me") { limited }
        val state = model(Who.Named("martin_k")).state.value
        assertTrue(state.isLimited)
        assertFalse(state.canChallenge || state.isBlocked)
        assertNull(state.watched)
    }

    @Test
    fun `the page never shows for a moment what this person may not see`() = runTest(dispatcher) {
        val limited = viewer { it.copy(canChallenge = false, access = ProfileAccess.Limited, h2h = null) }
        val gate = CompletableDeferred<Unit>()
        api.on("/api/players/martin_k/me") {
            gate.await()
            limited
        }
        val model = model(Who.Named("martin_k"))
        val seen = mutableListOf<ProfileState>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { model.state.collect(seen::add) }
        assertEquals(Page.Loading, seen.last().page)
        gate.complete(Unit)
        advanceUntilIdle()
        assertTrue(seen.last().isLimited)
        assertTrue(seen.none { it.page is Page.Loaded && !it.isLimited })
    }

    @Test
    fun `without an answer about this person the public part stands alone`() = runTest(dispatcher) {
        api.on("/api/players/martin_k/me") { throw ApiException(ApiError(ApiErrorCode.TIMEOUT)) }
        val state = model(Who.Named("martin_k")).state.value
        assertIs<Page.Loaded>(state.page)
        assertFalse(state.canChallenge || state.isLimited)
    }

    @Test
    fun `undo works after the page has gone`() = runTest(dispatcher) {
        val model = model(Who.Named("martin_k"))
        val answers = mutableListOf<Boolean>()
        model.block(true) { answers += it }
        // Left before the server has answered, and "Undo" is tapped on another page.
        model.viewModelScope.cancel()
        advanceUntilIdle()
        assertEquals(listOf(true), answers)
        model.block(false) { answers += it }
        advanceUntilIdle()
        assertEquals(listOf(true, true), answers)
        assertEquals(1, api.sentTo("/api/me/blocks/martin_k").size)
    }

    @Test
    fun `the next person finds nothing of the last one`() = runTest(dispatcher) {
        val session = FakeSession.of(api)
        val model = model(Who.Me, session)
        model.open(ProfileTab.Games)
        model.open(ProfileTab.Stats)
        advanceUntilIdle()
        assertNotNull(model.state.value.games.rows)
        assertTrue(model.state.value.stats.isNotEmpty())
        val slow = CompletableDeferred<Unit>()
        api.on("/api/me/milestones") {
            slow.await()
            JsonObject(emptyMap())
        }
        model.open(ProfileTab.Milestones)
        advanceUntilIdle()

        val me = session.state.value.me!!
        val own = RcJson.encodeToJsonElement(PlayerProfile.serializer(), api.send(ProfileApi.overview()).data)
        val answer = CompletableDeferred<Unit>()
        api.on(ProfileApi.overview().path) {
            answer.await()
            own
        }
        session.state.value = SessionState.SignedIn(me.copy(user = me.user.copy(ref = "somebody-else")))
        slow.complete(Unit)
        advanceUntilIdle()
        val state = model.state.value
        assertEquals("somebody-else", state.me?.user?.ref)
        assertEquals(Page.Loading, state.page)
        assertNull(state.games.rows)
        assertTrue(state.stats.isEmpty() && state.milestones == null)
        answer.complete(Unit)
        advanceUntilIdle()
        assertIs<Page.Loaded>(model.state.value.page)
    }

    @Test
    fun `a private profile is limited for everybody`() = runTest(dispatcher) {
        val private = profile { it.copy(access = ProfileAccess.Limited, overview = null) }
        api.on("/api/players/martin_k") { private }
        assertTrue(model(Who.Named("martin_k"), FakeSession()).state.value.isLimited)
    }

    @Test
    fun `nobody has this name`() = runTest(dispatcher) {
        api.on("/api/players/nobody_1") { throw ApiException(ApiError(ApiErrorCode.NOT_FOUND, status = 404)) }
        assertEquals(Page.Missing, model(Who.Named("nobody_1")).state.value.page)
    }

    @Test
    fun `without a network the page says so and loads again`() = runTest(dispatcher) {
        api.on("/api/players/martin_k") { throw ApiException(ApiError(ApiErrorCode.OFFLINE)) }
        val model = model(Who.Named("martin_k"))
        assertIs<Page.Failed>(model.state.value.page)
        val loaded = FixtureApi().send(PlayersApi.profile("martin_k")).data
        api.on("/api/players/martin_k") { RcJson.encodeToJsonElement(PlayerProfile.serializer(), loaded) }
        model.retry()
        advanceUntilIdle()
        assertIs<Page.Loaded>(model.state.value.page)
    }

    @Test
    fun `signed out the page is public and asks nothing about me`() = runTest(dispatcher) {
        val model = model(Who.Named("martin_k"), FakeSession())
        assertFalse(model.state.value.signedIn || model.state.value.canChallenge)
        assertTrue(api.sentTo("/api/players/martin_k/me").isEmpty())
    }

    @Test
    fun `my own public page is marked as mine`() = runTest(dispatcher) {
        val state = model(Who.Named("knightowl_88")).state.value
        assertTrue(state.isSelf && !state.isOwn && !state.canChallenge)
    }
}
