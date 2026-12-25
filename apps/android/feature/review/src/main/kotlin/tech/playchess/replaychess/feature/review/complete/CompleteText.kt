package tech.playchess.replaychess.feature.review.complete

import tech.playchess.replaychess.core.data.model.CompleteMoment
import tech.playchess.replaychess.core.data.model.MomentResult
import tech.playchess.replaychess.core.data.model.ReviewComplete
import tech.playchess.replaychess.feature.review.game.ReviewCopy
import tech.playchess.replaychess.feature.review.shared.grade

/** The words and numbers of RV5 (`apps/web/features/review/complete/copy.ts`). */
internal data class CompleteText(
    val state: State,
    val title: String,
    val lead: String,
    val tiles: List<Tile>,
    val primary: Primary,
    /** The first moment without an answer, and how many there are. */
    val open: Open? = null,
    val footnote: String? = null,
) {
    enum class State { Clean, NoMoments, Partial, Done }

    data class Tile(val label: String, val value: String)

    data class Open(val index: Int, val count: Int)

    sealed interface Primary {
        val label: String

        /** Forty seconds for each. */
        data class Drill(val count: Int) : Primary {
            override val label: String
                get() = "${if (count == 1) "Drill This Mistake" else "Drill These $count Mistakes"} · ~${((count * 40 + 59) / 60).coerceAtLeast(1)} min"
        }

        data object Home : Primary {
            override val label: String = "Back to Home"
        }

        data object PlayAgain : Primary {
            override val label: String = "Play Again"
        }
    }

    companion object {
        private const val NOTHING = "Nothing big to fix in this one."

        fun of(page: ReviewComplete): CompleteText {
            val count = page.moments.size
            val state = when {
                page.isClean -> State.Clean
                count == 0 -> State.NoMoments
                page.partial || page.reviewed < count -> State.Partial
                else -> State.Done
            }
            val isWalk = state == State.Partial || state == State.Done
            val added = page.added
            val unanswered = page.moments.indices.filter { page.moments[it].result == null }
            return CompleteText(
                state,
                title = when (state) {
                    State.Clean -> "Clean game"
                    State.NoMoments -> "No turning points in this game."
                    State.Partial, State.Done -> "Review complete"
                },
                lead = lead(page, state),
                tiles = tiles(page, state),
                primary = when {
                    isWalk && added != null && added > 0 && page.drillHref != null -> Primary.Drill(added)
                    isWalk && added == 0 -> Primary.Home
                    else -> Primary.PlayAgain
                },
                open = unanswered.firstOrNull()?.takeIf { state == State.Partial }?.let { Open(it, unanswered.size) },
                footnote = if (state == State.Clean && page.added != null && page.bestThisMonth) {
                    page.accuracy?.let { "Accuracy $it is your best this month." }
                } else {
                    null
                },
            )
        }

        private fun lead(page: ReviewComplete, state: State): String = when (state) {
            State.Clean -> {
                val best = page.bestDecision ?: NOTHING
                if (page.added == null) best else "Nothing went into your Mistake Bank. $best"
            }
            State.NoMoments -> NOTHING
            State.Partial, State.Done -> {
                val count = page.moments.size
                val moments = "$count ${if (count == 1) "moment" else "moments"}"
                (if (state == State.Partial) "${page.reviewed} of $moments" else moments) + " reviewed" + bank(page)
            }
        }

        /** The Mistake Bank can be off: then the server sends none of its fields. */
        private fun bank(page: ReviewComplete): String {
            val due = page.nextDueLabel?.let { " The first one comes back ${ReviewCopy.dayInSentence(it)}." }.orEmpty()
            return when (val added = page.added) {
                null -> "."
                0 -> " · nothing added to your Mistake Bank."
                else -> " · $added added to your Mistake Bank.$due"
            }
        }

        private fun tiles(page: ReviewComplete, state: State): List<Tile> {
            val accuracy = Tile("Accuracy", page.accuracy?.toString() ?: "—")
            val added = page.added
            return when (state) {
                State.Clean -> {
                    val brilliant = Tile("Brilliant", "${page.brilliant}")
                    when {
                        added != null -> listOf(accuracy, Tile("To drill", "0"), brilliant)
                        page.bestThisMonth -> listOf(accuracy, brilliant, Tile("Best this month", YES))
                        else -> listOf(accuracy, brilliant)
                    }
                }
                State.NoMoments -> listOf(accuracy) + page.standouts.take(1).map { Tile("Best move", it.moveLabel + it.san) }
                State.Partial, State.Done -> {
                    val moments = Tile("Moments", "${page.moments.size}")
                    if (added != null) listOf(accuracy, Tile("To drill", "$added"), moments) else listOf(accuracy, moments, Tile("Found", "${page.found}"))
                }
            }
        }

        const val YES = "✓"

        fun finishRow(count: Int): String = if (count == 1) "Finish the Last Moment" else "Finish the Last $count Moments"

        fun played(moment: CompleteMoment): String = "You played ${moment.moveLabel}${moment.playedSan} · best was ${moment.bestSan}"

        fun result(moment: CompleteMoment): String {
            val tail = when (moment.result) {
                MomentResult.Found -> "you found it"
                MomentResult.FoundRetry -> "you found it on retry"
                MomentResult.Revealed -> "you saw the answer"
                MomentResult.Unknown, null -> "not reviewed yet"
            }
            return "${moment.judgement.grade?.label ?: "Move"} · $tail"
        }
    }
}
