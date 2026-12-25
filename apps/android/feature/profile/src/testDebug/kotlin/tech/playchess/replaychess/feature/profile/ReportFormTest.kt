package tech.playchess.replaychess.feature.profile

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.HeadToHeadGame
import tech.playchess.replaychess.core.data.model.Report
import tech.playchess.replaychess.core.data.model.ReportReason
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.feature.profile.report.ReportForm
import tech.playchess.replaychess.feature.profile.report.ReportViewModel
import java.time.ZoneOffset
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ReportFormTest {
    private val martin = ReportTarget.Player("ref-1", "Martin K", "martin_k")
    private val dispatcher = StandardTestDispatcher()

    @BeforeTest fun start() = Dispatchers.setMain(dispatcher)

    @AfterTest fun stop() = Dispatchers.resetMain()

    @Test
    fun `a player is reported, or one game with the player`() {
        val form = ReportForm(martin)
        assertEquals(Report.Player("ref-1", ReportReason.Cheating, null), form.report("  "))
        assertEquals(Report.Game("game-9", "ref-1", ReportReason.Abuse, "Rude"), form.copy(reason = ReportReason.Abuse, game = "game-9").report(" Rude "))
        val name = form.copy(reason = ReportReason.InappropriateName, game = "game-9")
        assertFalse(name.takesGame)
        assertIs<Report.Player>(name.report(""))
    }

    @Test
    fun `a tournament is reported on its host`() {
        val report = ReportForm(ReportTarget.Tournament("Friday Blitz", "host-1", "Vera")).report("Bad words")
        assertEquals(Report.Player("host-1", ReportReason.InappropriateName, "Tournament “Friday Blitz”: Bad words"), report)
        val long = ReportForm(ReportTarget.Tournament("T", "h", "V")).report("x".repeat(600)) as Report.Player
        assertEquals(500, long.note?.length)
    }

    @Test
    fun `every target has a title, reasons and a body`() {
        val targets = listOf(
            martin, ReportTarget.Game("g", "p", "Vera"), ReportTarget.Tournament("T", "h", "V"), ReportTarget.CoachAnswer("m"),
            ReportTarget.SharedPosition("CODE"), ReportTarget.Mistake("c", "fen"), ReportTarget.Puzzle("p", "fen"),
        )
        for (target in targets) {
            val form = ReportForm(target)
            assertTrue(form.title.startsWith("Report "))
            assertEquals(ReportReason.Other, form.reasons.last().first)
            form.reasons.forEach { (reason, _) -> form.copy(reason = reason).report("note") }
        }
        assertNull(ReportForm(ReportTarget.CoachAnswer("m")).player)
        assertNull(ReportForm(ReportTarget.Player("r", "Gone")).player)
    }

    @Test
    fun `two games of one day are told apart by their time`() {
        val games = listOf(
            HeadToHeadGame("a", "2026-12-24T18:30:00Z"), HeadToHeadGame("b", "2026-12-24T09:05:00Z"), HeadToHeadGame("c", "2026-12-20T09:05:00Z"),
        )
        assertEquals(
            listOf("a" to "Your game of 24 Dec 2026, 18:30", "b" to "Your game of 24 Dec 2026, 09:05", "c" to "Your game of 20 Dec 2026"),
            ReportForm.gameLabels(games, ZoneOffset.UTC),
        )
    }

    @Test
    fun `too many reports`() {
        assertEquals("Too many reports. Try again in 2 min.", ReportForm.problem(ApiError(ApiErrorCode.RATE_LIMITED, retryAfterSeconds = 61)))
        assertEquals("Too many reports. Try again later.", ReportForm.problem(ApiError(ApiErrorCode.RATE_LIMITED)))
    }

    @Test
    fun `sending again after a failure keeps the key, a changed report gets a new one`() = runTest(dispatcher) {
        val api = FixtureApi()
        val model = ReportViewModel(martin, api, FakeSession.of(api), this)
        advanceUntilIdle()
        assertEquals(false, model.state.value.blocked)
        assertTrue(model.state.value.games.isNotEmpty())
        api.on("/api/reports") { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
        model.send()
        advanceUntilIdle()
        assertTrue(model.state.value.problem != null && !model.state.value.sent)
        model.send()
        advanceUntilIdle()
        model.note.setTextAndPlaceCursorAtEnd("He left every game")
        model.send()
        advanceUntilIdle()
        val keys = api.sentTo("/api/reports").map { it.idempotencyKey }
        assertEquals(keys[0], keys[1])
        assertNotEquals(keys[1], keys[2])
    }

    @Test
    fun `after a report the person can block`() = runTest(dispatcher) {
        val api = FixtureApi()
        val model = ReportViewModel(martin, api, FakeSession.of(api), this)
        advanceUntilIdle()
        model.send()
        advanceUntilIdle()
        assertTrue(model.state.value.sent)
        var worked: Boolean? = null
        model.block { worked = it }
        advanceUntilIdle()
        assertEquals(true, worked)
        assertEquals(true, model.state.value.blocked)
    }
}
