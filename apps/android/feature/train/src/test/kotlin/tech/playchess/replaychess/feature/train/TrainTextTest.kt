package tech.playchess.replaychess.feature.train

import androidx.compose.ui.unit.dp
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.BankCount
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.GradeCount
import tech.playchess.replaychess.core.data.model.OpeningLines
import tech.playchess.replaychess.core.data.model.PlanStepStatus
import tech.playchess.replaychess.core.data.model.PuzzleThemes
import tech.playchess.replaychess.core.data.model.ThemeGroup
import tech.playchess.replaychess.core.data.model.ThemeOption
import tech.playchess.replaychess.core.data.model.ThemeMastery
import tech.playchess.replaychess.core.data.model.TodayState
import tech.playchess.replaychess.core.data.model.TrainDayPrefs
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.EndReason
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TrainTextTest {
    // The hub

    @Test
    fun `streak and minutes, also at night`() = bench {
        val today = today()
        val day = today.copy(streak = today.streak.copy(current = 2), plannedMinutes = 12, weekdayLabel = "Thursday")
        assertEquals("2-day streak" to "12 min today", HubText.streak(day) to HubText.minutes(day))
        val night = day.copy(streak = today.streak.copy(current = 0), weekdayLabel = "Wednesday’s plan")
        assertEquals("No streak yet" to "12 min · Wednesday’s plan", HubText.streak(night) to HubText.minutes(night))
    }

    @Test
    fun `tags and spoken words of the steps`() = bench {
        val step = today().plan.steps.first()
            .copy(title = "Review 3 due mistakes", subtitle = "Mistake Bank · ~2 min", estMin = 2, status = PlanStepStatus.Due)
        assertEquals("Due now", HubText.tag(step, 0).first)
        assertEquals("Step 1 of 2, due now: Review 3 due mistakes, Mistake Bank, about 2 minutes", HubText.spoken(step, 0, 2))
        assertEquals("Step 2", HubText.tag(step.copy(status = PlanStepStatus.Next), 1).first)
        assertEquals("Done", HubText.tag(step.copy(status = PlanStepStatus.Done), 1).first)
    }

    @Test
    fun `the line when nothing is due`() = bench {
        val today = today()
        assertNull(HubText.waiting(today))
        fun line(count: Int) = HubText.waiting(
            today.copy(
                state = TodayState.NothingDue,
                due = today.due.copy(waitingLine = null),
                nextBatch = today.nextBatch?.copy(count = count, whenLabel = "tomorrow at 04:00"),
            ),
        )
        assertEquals("Next 3 reviews arrive tomorrow at 04:00.", line(3))
        assertEquals("Next 1 review arrives tomorrow at 04:00.", line(1))
    }

    @Test
    fun `rows of all training`() {
        assertEquals("Mistakes from your games land here", HubText.bank(BankCount(0, 0)))
        assertEquals("1 due · 1 position from your games", HubText.bank(BankCount(1, 1)))
        assertEquals("Pick a theme and start", HubText.puzzles(PuzzleThemes()))
        val themes = PuzzleThemes(listOf(ThemeMastery("fork", "Forks", 62), ThemeMastery("pin", "Pins", null)))
        assertEquals("Forks 62% · Pins New", HubText.puzzles(themes))
        assertEquals("2 due", HubText.openings(OpeningLines(due = 2, total = 4)))
        assertEquals("Next due Sat", HubText.openings(OpeningLines(due = 0, total = 4, nextDueLabel = "Sat")))
        assertEquals("1 line saved", HubText.openings(OpeningLines(due = 0, total = 1)))
    }

    @Test
    fun `a training day starts at four, also when the clocks change`() {
        val prefs = TrainDayPrefs(timeZone = "Europe/Berlin", dayStartHour = 4)
        val days = mapOf(
            "2026-12-24T22:59:00Z" to "2026-12-24",
            "2026-12-24T23:30:00Z" to "2026-12-24",
            "2026-12-25T02:59:00Z" to "2026-12-24",
            "2026-12-25T03:01:00Z" to "2026-12-25",
            "2026-10-25T00:30:00Z" to "2026-10-24",
            "2026-10-25T03:01:00Z" to "2026-10-25",
        )
        days.forEach { (now, key) -> assertEquals(key, TrainingDay.key(Instant.parse(now).toEpochMilli(), prefs), now) }
    }

    // Starting

    @Test
    fun `problems of a start`() {
        fun of(code: String, reason: String? = null, wait: Int? = null) =
            SessionProblem.of(ApiError(code, details = reason?.let(::reason), retryAfterSeconds = wait))
        assertEquals("You’ve started a lot of sessions this hour. Try again in 5 minutes.", of(ApiErrorCode.RATE_LIMITED, wait = 300)?.message)
        assertEquals("That’s Today’s Puzzles", of(ApiErrorCode.RATE_LIMITED, "daily_puzzle_limit")?.title)
        assertNull(of(ApiErrorCode.OFFLINE))
        assertEquals(listOf("shortly", "in a minute", "in 2 minutes"), listOf(null, 40, 61).map(SessionProblem::waitText))
    }

    @Test
    fun `seven themes first, the recommended ones on top`() {
        val options = List(10) { ThemeOption("t$it", "T$it", if (it < 8) ThemeGroup.Tactics else ThemeGroup.Mates, available = 5, recommended = it == 9) }
        val split = ThemeRowsSplit.of(options)
        assertEquals(7, split.first.size)
        assertEquals("t9", split.first.first().key)
        assertEquals(listOf("Tactics", "Mates"), split.groups.map { it.first })
        assertEquals(3, split.groups.sumOf { it.second.size })
    }

    // Grading

    @Test
    fun `intervals in words`() {
        assertEquals("Back in 4 days", comesBack("4 days"))
        assertEquals("Back in under 10 min", comesBack("< 10 min"))
        assertEquals("Good, next review in 4 days, suggested", Grade.Good.spoken("4 days", isSuggested = true, isPractice = false))
        assertEquals("Again, next review in under 10 min", Grade.Again.spoken("< 10 min", isSuggested = false, isPractice = false))
        assertEquals("Easy, practice: no schedule change", Grade.Easy.spoken(null, isSuggested = true, isPractice = true))
    }

    @Test
    fun `board, bar and sheet fit every window`() {
        val bar = 56.dp
        // A phone, a small one, both on their side, a tablet both ways, a fold, half of a phone.
        listOf(411 to 800, 360 to 560, 860 to 331, 640 to 280, 800 to 1200, 1280 to 700, 690 to 780, 411 to 330).forEach { (width, height) ->
            val room = TrainerRoom(width.dp, height.dp, covered = 24.dp)
            val name = "$width x $height, board ${room.board}"
            assertTrue(room.board >= 200.dp, name)
            when {
                room.isWide -> {
                    val line = if (room.isLow) 0.dp else 60.dp
                    assertTrue(room.board + line + 32.dp + room.covered <= room.height, name)
                    assertTrue(room.width - room.board >= 280.dp, name)
                }
                !room.isTiny -> assertTrue(room.height - room.board - TrainerRoom.ShortStatus - bar >= 88.dp, name)
            }
        }
        assertEquals(
            listOf(true, true, false, false),
            listOf(860 to 331, 640 to 280, 1280 to 700, 411 to 800).map { (width, height) -> TrainerRoom(width.dp, height.dp).isLow },
        )
        assertTrue(TrainerRoom(411.dp, 330.dp).isTiny)
        assertFalse(TrainerRoom(360.dp, 560.dp).isTiny)
    }

    @Test
    fun `tiles and bars of the summary`() = bench {
        val summary = api.send(TrainApi.end(DAILY, EndReason.Done)).data.let { it.copy(variant = "default", stats = it.stats.copy(skipped = 0)) }
        assertEquals(listOf("Solved", "First try", "With a hint"), SummaryText.tiles(summary).map { it.second })
        val perfect = summary.copy(variant = SummaryText.PERFECT, stats = summary.stats.copy(skipped = 2))
        assertEquals(listOf("Solved", "First try", "Hints", "Skipped"), SummaryText.tiles(perfect).map { it.second })
        val rows = listOf(GradeCount(Grade.Good, 1, "4 days"), GradeCount(Grade.Again))
        assertEquals(0.3f, SummaryText.share(rows[0], rows), 0.001f)
        assertEquals("Puzzle rating 1412 · −8", SummaryText.rating(1412, -8))
        assertEquals("Puzzle rating 1412", SummaryText.rating(1412, 0))
    }
}
