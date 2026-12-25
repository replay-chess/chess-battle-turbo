package tech.playchess.replaychess.feature.review.game

import tech.playchess.replaychess.core.chess.review.MomentPhase
import tech.playchess.replaychess.core.chess.review.MomentRun
import tech.playchess.replaychess.core.chess.review.ReviewText
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.ReviewGame

/** The words of the review screen (`apps/web/features/review/copy.ts`). */
internal object ReviewCopy {
    const val ANALYSING =
        "You can step through the moves already. Badges and the coach appear as each move is graded, usually within half a minute."
    const val FAILED_FOR_GOOD = "We couldn’t analyse this game. Your moves are still here."
    const val NOT_STARTED = "The analysis did not start. Your moves are still here."
    const val NO_MOMENTS = "No turning points to review in this game."
    const val CANNOT_START = "Couldn’t start the analysis. Try again."
    const val RETRY_FAILED = "Retry failed. Try again in a minute."
    const val STALE = "Couldn’t refresh the review. Your progress is saved."
    const val NO_PGN = "Couldn’t download the PGN. Try again."

    /** "Rapid 10+0 · C59 Two Knights · 0–1 resigned" */
    fun meta(game: ReviewGame): String = ReviewText.meta(game.tc.label, game.opening?.eco, game.opening?.name, unbroken(game.endLabel))

    /** "0-1 resigned" as "0–1 resigned", with a result that stays on one line. */
    fun unbroken(end: String): String = end.replace(RESULT, "$1\u2060–\u2060$2")

    fun cleanNote(review: Review): String {
        val hasLost = review.game.result == if (review.you == Side.WHITE) "0-1" else "1-0"
        val content = review.review
        return ReviewText.clean(hasLost, content?.bestDecision?.takeIf(String::isNotEmpty), content?.summary.orEmpty().map { it.t })
    }

    /** The label and the reason of a move without a grade. */
    fun ungraded(stage: Stage?): Pair<String, String?> = when (stage) {
        is Stage.Queued, Stage.Running, is Stage.Writing -> "Not graded yet." to "Still analysing this move."
        is Stage.Failed -> "Not graded." to "The engine did not reach this move."
        Stage.Skipped -> "Not graded." to ReviewText.TOO_SHORT
        Stage.NotReviewed, Stage.Done, null -> "Not graded." to null
    }

    fun analysing(percent: Int): String = if (percent > 0) "Analysing… $percent%" else "Analysing…"

    fun startReview(moments: Int): String = "Start Review · $moments ${if (moments == 1) "Moment" else "Moments"}"

    /** What the moment says once it is answered. The arrow is on the board only until the line plays. */
    fun best(run: MomentRun): String =
        if (run.phase == MomentPhase.LINE || run.isBest) "Best was ${run.moment.bestSan}" else run.bestText

    /** `replaychess-<white>-vs-<black>-2026-12-23.pgn` */
    fun pgnName(review: Review): String {
        val names = "${slug(review.players.w.name)}-vs-${slug(review.players.b.name)}"
        return listOf("replaychess-$names", review.game.playedAt.take(10)).filter(String::isNotEmpty).joinToString("-") + ".pgn"
    }

    private fun slug(name: String): String =
        name.lowercase().map { if (it in 'a'..'z' || it in '0'..'9' || it == '_') it else '-' }.joinToString("").split('-').filter(String::isNotEmpty).joinToString("-").take(40)

    /** "Tomorrow" is lower case inside a sentence; "Monday" and "Dec 27" stay. */
    fun dayInSentence(label: String): String =
        if (listOf("Today", "Tomorrow", "Now", "In ").any(label::startsWith)) label.replaceFirstChar(Char::lowercaseChar) else label

    private val RESULT = Regex("(\\d)[-–](\\d)")
}
