package tech.playchess.replaychess.core.chess.review

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

enum class AnalysisState { NONE, QUEUED, RUNNING, DONE, FAILED, SKIPPED }

/** The deep searches at the end of an analysis: number [at] of [of]. */
data class WritingStep(val at: Int, val of: Int)

/** How far the analysis is, in full moves: "move 23 of 61 · 38%". */
data class AnalysisProgress(val percent: Int, val movesDone: Int, val movesTotal: Int) {
    companion object {
        private const val WRITING_FROM = 95
        private const val WRITING_STEPS = 4

        fun of(graded: Int, total: Int): AnalysisProgress {
            val moves = (total + 1) / 2
            val done = min(moves, max(if (total > 0) 1 else 0, (graded + 1) / 2))
            return AnalysisProgress(if (total > 0) min(100, floor(graded * 100.0 / total + 0.5).toInt()) else 0, done, moves)
        }

        /** The moves are graded and the server writes the review; [step] is null until it has said how much there is to do. */
        fun writing(graded: Int, total: Int, step: WritingStep?): AnalysisProgress {
            val part = if (step != null && step.of > 0) WRITING_STEPS * min(step.at, step.of) / step.of else 0
            return of(graded, total).copy(percent = WRITING_FROM + part)
        }
    }
}

/** The words of the review screen that depend on numbers or on the state. */
object ReviewText {
    const val CLEAN = "No blunders, mistakes or misses. Nothing to drill from this one."
    const val TOO_SHORT = "This game is too short to review."
    private const val CLEAN_LOSS = "You kept the balance; the result came from elsewhere."
    private val CLEAN_LOSSES = setOf(
        CLEAN_LOSS,
        "You kept the balance; the game ended by resignation, not on the board.",
        "You kept the balance; the clock decided this one.",
        "You kept the balance; the game ended when you left it.",
    )
    private val FAMILY_WORD = Regex("""\s+(Defense|Defence|Opening|System)$""", RegexOption.IGNORE_CASE)

    fun queued(etaSeconds: Double?): String = "Waiting for the engine" + when {
        etaSeconds == null -> ""
        etaSeconds < 60 -> " · about ${max(1, floor(etaSeconds + 0.5).toInt())} s"
        else -> " · about ${floor(etaSeconds / 60 + 0.5).toInt()} min"
    }

    fun running(progress: AnalysisProgress): String = "Analysing · move ${progress.movesDone} of ${progress.movesTotal}"

    fun writing(step: WritingStep?): String {
        val count = if (step != null && step.of > 0) " · ${min(step.at, step.of)} of ${step.of}" else ""
        return "Finding your key moments…$count"
    }

    /**
     * "The engine stopped at move 16 of 27. Moves 1 to 15 are graded below."
     *
     * @param startPly the ply of the game's first move, see [ReviewLine.startPly]
     */
    fun failed(startPly: Int, totalPlies: Int, failedAtPly: Int): String {
        val lastPly = max(1, totalPlies) - 1
        fun number(ply: Int) = (startPly + ply) / 2 + 1
        val first = number(0)
        val stopped = number(failedAtPly.coerceIn(0, lastPly))
        val graded = when (stopped - 1) {
            in Int.MIN_VALUE until first -> "No move was graded before it stopped."
            first -> "Move $first is graded below."
            else -> "Moves $first to ${stopped - 1} are graded below."
        }
        return "The engine stopped at move $stopped of ${number(lastPly)}. $graded"
    }

    /** [retryAt] and [now] in milliseconds since the epoch. */
    fun retrying(retryAt: Long, now: Long): String {
        val seconds = max(0, (retryAt - now + 999).floorDiv(1_000))
        return if (seconds > 0) "Trying again in $seconds s." else "Trying again now."
    }

    /** "Stockfish 18 · depth 18 · on our server"; the labels come from the server. */
    fun engine(engineLabel: String, depthLabel: String): String = joined(engineLabel, depthLabel, "on our server")

    /** Null when no accuracy will come. */
    fun accuracy(state: AnalysisState, you: Int?, opponent: Int?): String? = when (state) {
        AnalysisState.QUEUED, AnalysisState.RUNNING -> "Accuracy …"
        AnalysisState.DONE -> you?.let { if (opponent == null) "Accuracy $it" else "Accuracy $it · opp $opponent" }
        AnalysisState.NONE, AnalysisState.FAILED, AnalysisState.SKIPPED -> null
    }

    /** The label of a move without a grade, and why it never gets one. */
    fun ungraded(state: AnalysisState): Pair<String, String?> = when (state) {
        AnalysisState.QUEUED, AnalysisState.RUNNING -> "Not graded yet" to null
        AnalysisState.SKIPPED -> "Not graded" to TOO_SHORT
        AnalysisState.NONE, AnalysisState.DONE, AnalysisState.FAILED -> "Not graded yet" to "The engine did not reach this move."
    }

    fun title(opponent: String): String = "Review · vs $opponent"

    /** "Rapid 10+0 · C59 Two Knights · 0–1 resigned". */
    fun meta(timeControl: String, eco: String?, opening: String?, ending: String): String =
        joined(timeControl, opening?.let { "${eco.orEmpty()} ${shortOpening(it)}".trim() }.orEmpty(), ending)

    /** "Two Knights Defense: Main Line" is "Two Knights". */
    fun shortOpening(name: String): String {
        val family = name.substringBefore(':').trim()
        return family.replace(FAMILY_WORD, "").trim().ifEmpty { family }
    }

    /** For a game without errors. The server's [summary] may already say why a clean game was lost. */
    fun clean(hasLost: Boolean, bestDecision: String?, summary: List<String>): String = when {
        !hasLost -> if (bestDecision == null) CLEAN else "$CLEAN $bestDecision"
        summary.any { it in CLEAN_LOSSES } -> CLEAN
        else -> "$CLEAN $CLEAN_LOSS"
    }

    private fun joined(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(" · ")
}
