package tech.playchess.replaychess.feature.game

import org.junit.Test
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ReviewSummaryStatus
import tech.playchess.replaychess.feature.game.model.GameOverModel
import tech.playchess.replaychess.feature.game.model.GameOverModel.Primary
import tech.playchess.replaychess.feature.game.model.ReviewFacts
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GameOverModelTest {
    private val review = ReviewSummaryStatus(ready = true, accuracy = 87, momentsCount = 3, coachLine = "Good centre.", coachLineVerified = true)

    @Test
    fun `an analysis on its way`() {
        val queued = GameOverModel.of(ReviewFacts(AnalysisStatus.Queued, etaSec = 40), plies = 30, isFresh = true)
        assertEquals("Waiting for the engine · about 40 s", queued.accuracy?.line)
        val running = GameOverModel.of(ReviewFacts(AnalysisStatus.Running, gradedPlies = 19, totalPlies = 30), 30, true)
        assertEquals(Primary.Analysing(63), running.primary)
        assertEquals("Analysing · move 10 of 15", running.accuracy?.line)
        assertEquals("Analysing · 63%", GameOverModel.button(running.primary!!, hasCoach = true))
        assertEquals(99, GameOverModel.percent(30, 30))
        assertEquals(0, GameOverModel.percent(3, 0))
    }

    @Test
    fun `a review that is ready`() {
        val done = GameOverModel.of(ReviewFacts(AnalysisStatus.Done, review = review), 30, true)
        assertEquals("Accuracy 87 · 3 moments to learn from", done.accuracy?.line)
        assertEquals("Good centre.", done.coachLine)
        assertTrue(done.coachLineVerified)
        assertEquals("See What the Coach Thinks", GameOverModel.button(done.primary!!, hasCoach = true))
        assertEquals("See Your Review", GameOverModel.button(done.primary, hasCoach = false))
        assertEquals("Accuracy 87 · 1 moment to learn from", GameOverModel.headline(review.copy(momentsCount = 1)))
        assertEquals("Accuracy 87 · Clean game", GameOverModel.headline(review.copy(momentsCount = 0)))
    }

    @Test
    fun `nothing to open, and nothing known`() {
        assertNull(GameOverModel.of(null, plies = 5, isFresh = true).primary)
        assertEquals(Primary.Analysing(0), GameOverModel.of(null, plies = 6, isFresh = true).primary)
        assertEquals(Primary.Open, GameOverModel.of(null, plies = 6, isFresh = false).primary)
        assertNull(GameOverModel.of(ReviewFacts(AnalysisStatus.Skipped), 40, true).primary)
        assertEquals("Review paused · retrying", GameOverModel.of(ReviewFacts(AnalysisStatus.Failed, isRetryable = true), 40, true).accuracy?.line)
        assertEquals("Waiting for the engine · about 2 min", GameOverModel.queued(130))
    }
}
