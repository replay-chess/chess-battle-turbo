@file:OptIn(ExperimentalCoroutinesApi::class)

package tech.playchess.replaychess.feature.learn

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.model.DrillCard
import tech.playchess.replaychess.core.data.model.DrillSaved
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.OutboxResult
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.feature.learn.drill.DrillState
import tech.playchess.replaychess.feature.learn.drill.DrillViewModel
import tech.playchess.replaychess.feature.learn.openings.OpeningViewModel
import tech.playchess.replaychess.feature.learn.openings.OpeningsState
import tech.playchess.replaychess.feature.learn.openings.OpeningsViewModel
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.Visitor
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The openings catalogue, one opening and its drill. */
class OpeningsTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val status = FakeStatus()
    private val analytics = FakeAnalytics()
    private val senses = FakeSenses()
    private val outbox = FakeOutbox()
    private var session = FakeSession.of("member-default")

    private fun openings(start: LearnSection.Openings = LearnSection.Openings()) = OpeningsViewModel(start, api, session, status, analytics)
    private fun opening(slug: String = "italian-game") = OpeningViewModel(slug, api, session, status, senses, senses, analytics)
    private fun TestScope.drill(slug: String = "italian-game") =
        DrillViewModel(slug, api, session, status, senses, senses, outbox, FakeClock { testScheduler.currentTime }, analytics)

    private fun TestScope.settle() {
        Snapshot.sendApplyNotifications()
        advanceUntilIdle()
    }

    private val OpeningsState.slugs get() = rows.map { it.slug }

    @Test
    fun `all openings, then one family`() = runTest {
        val model = openings()
        settle()
        assertEquals(18, model.state.value.rows.size)
        assertFalse(model.state.value.isLoading)

        model.pick(EcoFamily.C)
        settle()
        assertTrue(model.state.value.rows.all { it.eco.startsWith("C") })
        assertEquals("openings_family_selected", analytics.names.last())
        assertTrue(api.paths.last().contains("family=c"))
    }

    @Test
    fun `a link can choose the family`() = runTest {
        val model = openings(LearnSection.Openings(eco = 'b'))
        settle()
        assertEquals(EcoFamily.B, model.state.value.family)
        assertTrue(model.state.value.rows.all { it.eco.startsWith("B") })
    }

    @Test
    fun `a search waits for the person to stop typing and is asked once`() = runTest {
        val model = openings()
        settle()
        val asked = api.paths.size
        for (text in listOf("i", "it", "ita", "italian")) {
            model.query.setTextAndPlaceCursorAtEnd(text)
            Snapshot.sendApplyNotifications()
            advanceTimeBy(50)
        }
        runCurrent()
        assertEquals(OpeningsState.Status.Searching, model.state.value.status)
        assertEquals(18, model.state.value.rows.size, "the rows of before stay")
        settle()
        assertEquals(asked + 1, api.paths.size)
        assertTrue(api.paths.last().contains("q=italian"))
        assertEquals(listOf("italian-game"), model.state.value.slugs)
        assertEquals("1 match", model.state.value.statusText)

        model.clearSearch()
        settle()
        assertEquals(18, model.state.value.rows.size)
    }

    @Test
    fun `one letter is no search yet`() = runTest {
        val model = openings()
        settle()
        val asked = api.paths.size
        model.query.setTextAndPlaceCursorAtEnd("q")
        settle()
        assertEquals(asked, api.paths.size)
    }

    @Test
    fun `nothing found, and a search that fails`() = runTest {
        val model = openings()
        settle()
        model.query.setTextAndPlaceCursorAtEnd("zzz")
        settle()
        assertEquals(OpeningsState.Status.NoMatch("zzz"), model.state.value.status)

        api.problem = ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 12)
        model.query.setTextAndPlaceCursorAtEnd("sicilian")
        Snapshot.sendApplyNotifications()
        advanceTimeBy(300)
        assertEquals("Couldn’t search the openings. Try again in 12\u00A0s.", model.state.value.statusText)
        assertEquals(emptyList(), model.state.value.rows)
        advanceTimeBy(2_000)
        assertEquals("Couldn’t search the openings. Try again in 10\u00A0s.", model.state.value.statusText)
        settle()
        assertEquals("Couldn’t search the openings.", model.state.value.statusText)

        api.problem = null
        model.refresh()
        settle()
        assertTrue("sicilian-defense" in model.state.value.slugs)
    }

    @Test
    fun `a search that is taken back leaves the list as it was`() = runTest {
        val model = openings()
        settle()
        val before = model.state.value
        assertEquals("18 openings", before.statusText)

        // The network goes while the person types, and the words are gone before the search has failed.
        api.problem = FakeApi.OFFLINE
        model.query.setTextAndPlaceCursorAtEnd("ital")
        Snapshot.sendApplyNotifications()
        advanceTimeBy(50)
        assertEquals("Searching…", model.state.value.statusText)
        assertTrue(model.state.value.isStale)
        model.clearSearch()
        settle()
        assertEquals("18 openings", model.state.value.statusText)
        assertEquals(before.slugs, model.state.value.slugs)
        assertFalse(model.state.value.isStale)
        assertTrue(model.state.value.isOffline)
    }

    @Test
    fun `after a search that failed the list comes from the phone`() = runTest {
        api.keeps = true
        val model = openings()
        settle()
        api.problem = FakeApi.OFFLINE
        model.query.setTextAndPlaceCursorAtEnd("ital")
        settle()
        assertEquals(emptyList(), model.state.value.rows)

        model.clearSearch()
        settle()
        assertEquals(18, model.state.value.rows.size)
        assertEquals("18 openings", model.state.value.statusText)
    }

    @Test
    fun `another family that does not come does not hide the way back`() = runTest {
        val model = openings()
        settle()
        api.problem = FakeApi.OFFLINE
        model.pick(EcoFamily.E)
        settle()
        assertEquals(ApiErrorCode.OFFLINE, model.state.value.error?.code)
        assertNull(model.state.value.statusText, "the number belongs to the list of before")

        api.keeps = true
        model.pick(null)
        settle()
        assertNull(model.state.value.error)
        assertEquals(18, model.state.value.rows.size)
    }

    @Test
    fun `without a network the list says so, although nothing failed`() = runTest {
        val model = openings()
        settle()
        assertFalse(model.state.value.isOffline)
        // An answer with a catalogue version never changes, so the client does not ask again.
        status.online.value = false
        model.refresh()
        settle()
        assertTrue(model.state.value.isOffline)
        status.online.value = true
        settle()
        assertFalse(model.state.value.isOffline)
    }

    @Test
    fun `a search that needs the network is asked again when it is back`() = runTest {
        val model = openings()
        settle()
        status.online.value = false
        api.problem = FakeApi.OFFLINE
        model.query.setTextAndPlaceCursorAtEnd("italian")
        settle()
        assertEquals(OpeningsState.Status.SearchFailed(null), model.state.value.status)
        api.problem = null
        status.online.value = true
        settle()
        assertEquals(listOf("italian-game"), model.state.value.slugs)
    }

    @Test
    fun `the list goes on, and begins again when the catalogue has changed`() = runTest {
        val paged = PagedApi(api)
        val model = OpeningsViewModel(LearnSection.Openings(), paged, session, status, analytics)
        settle()
        assertEquals(10, model.state.value.rows.size)
        assertTrue(model.state.value.hasMore)

        model.loadMore()
        model.loadMore()
        settle()
        assertEquals(18, model.state.value.rows.size)
        assertFalse(model.state.value.hasMore)
        assertEquals(2, paged.asked)

        paged.next = ApiError(ApiErrorCode.TIMEOUT)
        model.refresh()
        settle()
        model.loadMore()
        settle()
        assertTrue(model.state.value.couldNotLoadMore)
        assertEquals(10, model.state.value.rows.size)

        paged.next = ApiError(ApiErrorCode.VALIDATION_FAILED, status = 400)
        val before = paged.asked
        model.loadMore()
        settle()
        assertEquals(before + 2, paged.asked, "the page that was refused, and the first page again")
        assertFalse(model.state.value.couldNotLoadMore)
    }

    /** The openings in pages of ten. */
    private class PagedApi(private val api: FakeApi) : ApiClient by api {
        var asked = 0
        var next: ApiError? = null

        @Suppress("UNCHECKED_CAST")
        override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
            asked += 1
            val isNext = request.query.any { it.first == "cursor" }
            if (isNext) next?.let { throw ApiException(it) }
            val all = api.send(request)
            val rows = all.data as List<*>
            return all.copy(data = (if (isNext) rows.drop(10) else rows.take(10)) as T, nextCursor = if (isNext) null else "10")
        }
    }

    @Test
    fun `an opening is stepped through with sounds`() = runTest {
        val model = opening()
        settle()
        assertEquals(INITIAL_FEN, model.state.value.fen)
        assertEquals("Move 0 of 10", model.state.value.label)
        assertTrue(model.state.value.idea.startsWith("Open Games & French Defense"))

        model.goTo(1)
        settle()
        assertEquals("Board. After 1.e4.", model.state.value.boardLabel)
        assertEquals(listOf(SoundCue.Move), senses.sounds)

        model.goTo(99)
        settle()
        assertEquals(10, model.state.value.ply)
        assertFalse(model.state.value.canGoOn)
        assertEquals(1, senses.sounds.size, "a jump makes no sound")
    }

    @Test
    fun `the line plays by itself, stops for the hand and starts again at the end`() = runTest {
        val model = opening()
        settle()
        model.togglePlay()
        advanceTimeBy(OpeningViewModel.MOVE_MILLIS * 3 + 1)
        assertEquals(3, model.state.value.ply)
        assertTrue(model.state.value.isPlaying)

        model.goTo(2)
        settle()
        assertEquals(2, model.state.value.ply)
        assertFalse(model.state.value.isPlaying)

        model.togglePlay()
        settle()
        assertEquals(10, model.state.value.ply)
        assertFalse(model.state.value.isPlaying)

        model.togglePlay()
        runCurrent()
        assertEquals(0, model.state.value.ply)
    }

    // The drill

    /** The person's moves of the Italian: White's half of ten. */
    private fun TestScope.playAll(model: DrillViewModel) {
        while (true) {
            settle()
            val run = assertNotNull(model.state.value.run)
            if (run.isComplete) return
            model.play(run.line.steps[run.ply].uci)
        }
    }

    @Test
    fun `a line from memory goes to the review queue`() = runTest {
        outbox.server = { OutboxResult.Drill("italian-game", it.id, DrillSaved(DrillCard("card", "2026-12-28T00:00:00.000Z", "in 4 days"))) }
        val model = drill()
        settle()
        assertEquals("Drill the Italian", model.state.value.title)
        playAll(model)
        settle()
        val state = model.state.value
        assertEquals("Line complete. In your review queue · in 4 days.", state.closing)
        assertEquals("No mistakes · no hints", DrillState.result(assertNotNull(state.run?.score)))
        assertEquals(1f, state.progress)
        assertEquals(1, outbox.added.size)
        assertEquals(HapticCue.Achievement, senses.haptics.last())
    }

    @Test
    fun `a wrong move is said and goes back`() = runTest {
        val model = drill()
        settle()
        model.play("d2d4")
        runCurrent()
        assertEquals(1, model.state.value.run?.mistakes)
        assertTrue(model.state.value.words.contains("d4"))
        assertFalse('\'' in model.state.value.words)
        assertEquals(SoundCue.Illegal, senses.sounds.last())
        settle()
        assertEquals(0, model.state.value.run?.ply)
        model.play("e2e4")
        settle()
        assertEquals(2, model.state.value.run?.ply, "Black has answered")
    }

    @Test
    fun `without a connection the result waits on the phone, once`() = runTest {
        val model = drill()
        playAll(model)
        settle()
        assertEquals(DrillState.Save.Waiting, model.state.value.save)
        model.save()
        settle()
        assertEquals(1, outbox.kept.size)
    }

    @Test
    fun `a person who is no member drills without saving`() = runTest {
        session = FakeSession.of("signed-out")
        val model = drill()
        playAll(model)
        assertEquals(DrillState.Save.NeedsMembership(Visitor.Out), model.state.value.save)
        assertEquals(emptyList(), outbox.added)
        assertTrue("learn_paywall_hit" in analytics.names)
    }

    @Test
    fun `the line of a person who joins at the end is kept after all`() = runTest {
        session = FakeSession.of("lapsed")
        val model = drill()
        playAll(model)
        assertEquals(DrillState.Save.NeedsMembership(Visitor.Lapsed), model.state.value.save)
        assertEquals("Line complete. Renew your membership to get this line back tomorrow.", model.state.value.closing)

        outbox.server = { OutboxResult.Drill("italian-game", it.id, DrillSaved(DrillCard("card", "2026-12-28T00:00:00.000Z", "in 4 days"))) }
        session.state.value = FakeSession.state("member-default")
        settle()
        assertEquals(DrillState.Save.Saved("in 4 days"), model.state.value.save)
        assertEquals(1, outbox.added.size)
    }

    @Test
    fun `a result that a connection alone cannot send does not promise it`() = runTest {
        val model = drill()
        playAll(model)
        settle()
        assertEquals("Line complete. Saved on this device. It goes to your review queue when you’re back online.", model.state.value.closing)

        val ended = drill()
        settle()
        outbox.server = {
            session.state.value = FakeSession.state("lapsed")
            null
        }
        playAll(ended)
        settle()
        assertEquals(DrillState.Save.NeedsMembership(Visitor.Lapsed), ended.state.value.save)
    }

    @Test
    fun `a newer line replaces the one on the phone, but not while somebody plays`() = runTest {
        api.keeps = true
        val gate = CompletableDeferred<Unit>()
        api.gate = gate
        val newer = ChangedLine(api)
        val fresh = DrillViewModel("italian-game", newer, session, status, senses, senses, outbox, FakeClock { testScheduler.currentTime }, analytics)
        val busy = DrillViewModel("italian-game", newer, session, status, senses, senses, outbox, FakeClock { testScheduler.currentTime }, analytics)
        settle()
        assertEquals("Drill the Italian", fresh.state.value.title)
        busy.play("e2e4")
        gate.complete(Unit)
        settle()
        assertEquals("Drill the Changed", fresh.state.value.title)
        assertEquals("Drill the Italian", busy.state.value.title)
        assertEquals(2, busy.state.value.run?.ply)
    }

    /** The server has another name for the opening than the phone. */
    private class ChangedLine(private val api: FakeApi) : ApiClient by api {
        @Suppress("UNCHECKED_CAST")
        override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
            val answer = api.send(request)
            return answer.copy(data = (answer.data as OpeningDetail).copy(name = "Changed Game") as T)
        }
    }

    @Test
    fun `the server can refuse a result`() = runTest {
        outbox.server = { OutboxResult.Refused(it.stream, listOf(it.id), ApiError(ApiErrorCode.VALIDATION_FAILED, status = 400)) }
        val model = drill()
        playAll(model)
        settle()
        assertEquals("Line complete. We couldn’t save it to your queue.", model.state.value.closing)

        outbox.server = { OutboxResult.NeedsMembership(ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402)) }
        model.save()
        settle()
        assertIs<DrillState.Save.NeedsMembership>(model.state.value.save)
    }

    @Test
    fun `again is a new attempt`() = runTest {
        val model = drill()
        playAll(model)
        settle()
        model.restart()
        settle()
        assertEquals(0, model.state.value.run?.ply)
        assertNull(model.state.value.save)
        playAll(model)
        settle()
        assertEquals(2, outbox.added.distinctBy { it.id }.size)
    }

    @Test
    fun `an opening that is not there, and a line that is too short`() = runTest {
        val missing = drill("nobody")
        settle()
        assertTrue(missing.state.value.page.isMissing)
        val short = opening("sicilian-defense")
        settle()
        assertEquals(short.state.value.count >= 4, short.state.value.canDrill)
    }
}
