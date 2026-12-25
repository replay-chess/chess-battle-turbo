package tech.playchess.replaychess.feature.game.model

import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.LegendSummary
import tech.playchess.replaychess.core.data.model.ReviewStatus
import tech.playchess.replaychess.core.data.model.ReviewSummaryStatus
import kotlin.math.roundToInt

/** What is known about the analysis of one game. */
internal data class ReviewFacts(
    val status: AnalysisStatus,
    val gradedPlies: Int = 0,
    val totalPlies: Int = 0,
    val etaSec: Int? = null,
    val isRetryable: Boolean = false,
    val review: ReviewSummaryStatus? = null,
    val comparison: LegendSummary? = null,
) {
    /** The coach's first line comes from a template; its own text follows within seconds. */
    val waitsForText: Boolean
        get() = status == AnalysisStatus.Done && review?.coachLine != null && !review.coachLineVerified

    val isNone: Boolean get() = status == AnalysisStatus.None || status == AnalysisStatus.Unknown

    companion object {
        fun of(answer: ReviewStatus) = ReviewFacts(
            status = answer.analysis.status,
            gradedPlies = answer.analysis.gradedPlies,
            totalPlies = answer.analysis.totalPlies,
            etaSec = answer.analysis.etaSec,
            isRetryable = answer.analysis.retryable,
            review = answer.review,
            comparison = answer.comparison,
        )
    }
}

/** What the result card says about the review (docs/native/analysis/05 "Game over"). */
internal data class GameOverModel(
    val primary: Primary? = null,
    val accuracy: Accuracy? = null,
    val coachLine: String? = null,
    val coachLineVerified: Boolean = false,
) {
    sealed interface Primary {
        /** "Analysing · 64%": nothing to open yet. */
        data class Analysing(val percent: Int) : Primary
        data object Coach : Primary
        data object Open : Primary
    }

    sealed interface Accuracy {
        val line: String

        /** [share] from 0 to 1. */
        data class Analysing(override val line: String, val share: Float) : Accuracy
        data class Done(override val line: String) : Accuracy
        data class Paused(override val line: String) : Accuracy
    }

    companion object {
        /** Shorter games are not analysed. */
        const val MINIMUM_PLIES = 6
        private const val LONGEST_COACH_LINE = 160

        /** [isFresh]: the game ended a moment ago, so a missing status means that the analysis is on its way. */
        fun of(facts: ReviewFacts?, plies: Int, isFresh: Boolean): GameOverModel = when (facts?.status ?: AnalysisStatus.None) {
            AnalysisStatus.Queued -> waiting(0, queued(facts?.etaSec))
            AnalysisStatus.Running -> {
                val graded = facts?.gradedPlies ?: 0
                val total = facts?.totalPlies ?: 0
                val moves = (total + 1) / 2
                val move = minOf(moves, maxOf(if (total > 0) 1 else 0, (graded + 1) / 2))
                waiting(percent(graded, total), "Analysing · move $move of $moves")
            }
            AnalysisStatus.Done -> {
                val review = facts?.review
                GameOverModel(
                    primary = Primary.Coach,
                    accuracy = review?.let { Accuracy.Done(headline(it)) },
                    coachLine = review?.coachLine?.take(LONGEST_COACH_LINE),
                    coachLineVerified = review != null && review.ready && review.coachLineVerified,
                )
            }
            AnalysisStatus.Failed ->
                GameOverModel(Primary.Open, Accuracy.Paused(if (facts?.isRetryable == true) "Review paused · retrying" else "Review paused"))
            AnalysisStatus.Skipped -> GameOverModel()
            AnalysisStatus.None, AnalysisStatus.Unknown -> when {
                plies < MINIMUM_PLIES -> GameOverModel()
                isFresh -> waiting(0, queued(null))
                else -> GameOverModel(Primary.Open)
            }
        }

        private fun waiting(percent: Int, line: String) =
            GameOverModel(Primary.Analysing(percent), Accuracy.Analysing(line, percent / 100f))

        /** Never 100 before the analysis is done. */
        fun percent(graded: Int, total: Int): Int = if (total <= 0) 0 else (graded * 100 / total).coerceIn(0, 99)

        fun queued(seconds: Int?): String = "Waiting for the engine" + when {
            seconds == null -> ""
            seconds < 60 -> " · about ${maxOf(1, seconds)} s"
            else -> " · about ${(seconds / 60.0).roundToInt()} min"
        }

        fun headline(review: ReviewSummaryStatus): String {
            val count = review.momentsCount
            val tail = if (review.isClean || count == 0) "Clean game" else "$count ${if (count == 1) "moment" else "moments"} to learn from"
            return review.accuracy?.let { "Accuracy $it · $tail" } ?: tail
        }

        fun button(primary: Primary, hasCoach: Boolean): String = when (primary) {
            is Primary.Analysing -> "Analysing · ${primary.percent}%"
            Primary.Coach -> if (hasCoach) "See What the Coach Thinks" else "See Your Review"
            Primary.Open -> "Open Review"
        }
    }
}
