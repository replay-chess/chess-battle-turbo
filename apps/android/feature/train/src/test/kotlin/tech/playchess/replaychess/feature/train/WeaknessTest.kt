package tech.playchess.replaychess.feature.train

import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.JsonElement
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessFailure
import tech.playchess.replaychess.core.data.model.WeaknessGames
import tech.playchess.replaychess.core.data.model.WeaknessProgress
import tech.playchess.replaychess.core.data.model.WeaknessRow
import tech.playchess.replaychess.core.data.model.WeaknessStatus
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.user.UserEvent
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class WeaknessTest {
    // What a drill holds

    private fun row(inBank: Int, matchable: Boolean = true, pattern: String = "fork") =
        WeaknessRow(rank = 1, pattern = pattern, slug = pattern, label = "Forks", noun = "fork", inBank = inBank, matchable = matchable)

    @Test
    fun `what a drill holds`() {
        class Case(val inBank: Int, val size: Int, val mix: Boolean, val matchable: Boolean, val own: Int, val puzzles: Int)
        listOf(
            Case(0, 10, true, true, 0, 10),
            Case(0, 10, false, true, 0, 10),
            Case(3, 10, true, true, 3, 7),
            Case(6, 10, true, true, 6, 4),
            Case(25, 10, true, true, 6, 4),
            Case(25, 20, true, true, 12, 8),
            Case(25, 20, false, true, 20, 0),
            Case(3, 10, false, true, 3, 0),
            Case(3, 10, true, false, 3, 0),
            Case(0, 10, true, false, 0, 0),
        ).forEachIndexed { i, case ->
            val preview = DrillPreview.of(row(case.inBank, case.matchable), case.size, case.mix, rating = 1512)
            assertEquals(case.own to case.puzzles, preview.own to preview.puzzles, "case $i")
        }
    }

    @Test
    fun `its words`() {
        val mixed = DrillPreview.of(row(6), 10, mix = true, rating = 1512)
        assertEquals("6 from your games + 4 matched Lichess puzzles near 1512", mixed.line)
        assertEquals("Start Drill · 10 Positions · ~5 min", mixed.button)
        assertEquals("6 from your games only (6 in your bank)", DrillPreview.of(row(6), 10, mix = false, rating = 1512).line)
        val none = DrillPreview.of(row(0), 10, mix = true, rating = null)
        assertEquals("10 matched Lichess puzzles at your level", none.line)
        assertEquals("None of your fork positions are in your bank; this drill uses matched puzzles", none.lock)
        assertTrue("no clock" in DrillPreview.of(row(4, matchable = false, pattern = "rc:timePressure"), 10, mix = true, rating = null).lock.orEmpty())
        assertEquals("Start Drill", DrillPreview.of(row(0, matchable = false), 10, mix = true, rating = null).button)
    }

    @Test
    fun `time left, quarters, titles`() {
        assertEquals(
            listOf("Working…", "about a minute left", "about 10 minutes left", "about 2 hours left"),
            listOf(null, 89, 600, 7200).map(WeaknessText::eta),
        )
        assertEquals(listOf("", "Profile 25% built", "Your profile is ready"), listOf(24, 40, 100).map(WeaknessText::announcement))
        fun title(games: Int) = WeaknessText.insufficientTitle(WeaknessGames(analysed = games, inScope = games))
        assertTrue(title(0).startsWith("Play or import 20 games"))
        assertTrue(title(19).startsWith("1 more game and"))
        assertTrue(title(12).startsWith("8 more games and"))
        assertEquals(listOf(15, 50, 86), listOf(0, 10, 30).map(WeaknessText::startPct))
    }

    @Test
    fun `both bars of every row share one scale`() = bench {
        val profile = weakness()
        val scale = WeaknessText.scale(profile.top)
        assertTrue(profile.top.all { it.you <= scale && (it.band ?: 0.0) <= scale })
        assertEquals(1.0, WeaknessText.scale(emptyList()))
        assertTrue(WeaknessText.spoken(profile.top.first(), hasBand = true).startsWith("1. Missed threats. You 1.4 per 100 moves, rating band 0.3."))
    }

    // The screen

    private val line = MutableStateFlow(RealtimeStatus.Live)

    private fun Bench.model(): WeaknessViewModel {
        val realtime = mockk<Realtime> { every { status } returns line }
        return WeaknessViewModel(api, session, analytics, clock, realtime, starter, events)
    }

    private fun json(profile: Weakness): JsonElement = RcJson.encodeToJsonElement(Weakness.serializer(), profile)

    private suspend fun Bench.computing(pct: Int = 40) =
        weakness().copy(status = WeaknessStatus.Computing, progress = WeaknessProgress(pct = pct, etaSec = 100, analysed = 8, target = 20))

    @Test
    fun `progress only goes forward, and what became ready waits for a tap`() = bench {
        val done = weakness().copy(version = 5, seenVersion = 4)
        var answer = computing()
        api.answer = { if (it.path == "/api/train/weakness") json(answer) else null }
        val model = model()
        model.profile.load()
        scope.runCurrent()
        sentEvents.emit(UserEvent.WeaknessProgressed(pct = 30, etaSec = 50, analysed = 9, target = 20))
        scope.runCurrent()
        assertEquals(40 to 9, model.profile.state.value.value?.progress?.let { it.pct to it.analysed })
        answer = done
        sentEvents.emit(UserEvent.WeaknessReady("key"))
        scope.runCurrent()
        assertTrue(model.ui.value.justReady)
        assertTrue(api.sentTo("/api/train/weakness/seen").isEmpty())
        model.showResult()
        scope.runCurrent()
        assertFalse(model.ui.value.justReady)
        assertEquals(1, api.sentTo("/api/train/weakness/seen").size)
        assertFalse(session.badges.weaknessReady)
        model.showResult()
        scope.runCurrent()
        assertEquals(1, api.sentTo("/api/train/weakness/seen").size)
    }

    @Test
    fun `a finished profile is counted as seen at once and never announced`() = bench {
        api.answer = { null }
        val profile = weakness().copy(version = 5, seenVersion = 4)
        api.answer = { if (it.path == "/api/train/weakness") json(profile) else null }
        val model = model()
        model.profile.load()
        scope.runCurrent()
        assertFalse(model.ui.value.justReady)
        assertEquals(1, api.sentTo("/api/train/weakness/seen").size)
        assertEquals("ready", analytics.named("weakness_viewed").single()["status"])
    }

    @Test
    fun `Retry shows the first stage and goes back when the server says no`() = bench {
        val failed = weakness().copy(status = WeaknessStatus.Failed, failure = WeaknessFailure("compute_failed", retryable = true), progress = WeaknessProgress())
        api.answer = {
            when {
                it.path == "/api/train/weakness" -> json(failed)
                it.path.endsWith("recompute") -> throw failure(ApiErrorCode.RATE_LIMITED, retryAfter = 60, status = 429)
                else -> null
            }
        }
        val model = model()
        model.profile.load()
        scope.runCurrent()
        model.retry()
        assertEquals(WeaknessStatus.Computing, model.profile.state.value.value?.status)
        scope.runCurrent()
        assertEquals(WeaknessStatus.Failed, model.profile.state.value.value?.status)
        assertEquals(60, model.ui.value.pause?.secondsLeft(clock.nowMillis()))
        assertFalse(model.ui.value.isAsking)
    }

    @Test
    fun `a build that nobody works on is asked for again, once`() = bench {
        val orphan = computing().let { it.copy(progress = it.progress?.copy(orphaned = true)) }
        api.answer = { if (it.path == "/api/train/weakness") json(orphan) else null }
        val model = model()
        repeat(3) {
            model.profile.load(fresh = true)
            scope.runCurrent()
        }
        assertEquals(1, api.sentTo("/api/train/weakness/recompute").size)
    }

    @Test
    fun `without the socket it looks itself`() = bench { background: CoroutineScope ->
        val profile = computing()
        api.answer = { if (it.path == "/api/train/weakness") json(profile) else null }
        val model = model()
        model.profile.load()
        scope.runCurrent()
        background.launch { model.poll() }
        val before = api.sentTo("/api/train/weakness").size
        scope.advanceTimeBy(20_000)
        assertEquals(before, api.sentTo("/api/train/weakness").size)
        line.value = RealtimeStatus.Reconnecting
        scope.advanceTimeBy(20_000)
        assertTrue(api.sentTo("/api/train/weakness").size > before + 4)
    }

    @Test
    fun `a drill starts with what was chosen`() = bench {
        val model = model()
        val row = weakness().top.first()
        val preview = DrillPreview.of(row, 10, mix = true, rating = null)
        assertNotNull(model.start(row, 10, preview))
        val body = api.sentTo("/api/train/sessions").single().body.toString()
        assertTrue("\"pattern\":\"${row.pattern}\"" in body && "\"size\":10" in body && "\"mix\":true" in body, body)
        assertNull(starter.state.value.pause)
    }

    @Test
    fun `a drill without a membership loads the page again, which shows the card`() = bench {
        val model = model()
        val row = weakness().top.first()
        api.answer = { throw failure(ApiErrorCode.SUBSCRIPTION_REQUIRED, reason("expired"), status = 402) }
        assertNull(model.start(row, 10, DrillPreview.of(row, 10, mix = true, rating = null)))
        scope.runCurrent()
        assertEquals(402, model.profile.state.value.error?.status)
    }
}
