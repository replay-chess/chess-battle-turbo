package tech.playchess.replaychess.core.chess.lesson

import kotlin.math.max

/** How a checkpoint was solved. */
enum class CheckpointOutcome(val wire: String) {
    FIRST_TRY("first_try"),

    /** It costs no star. */
    AFTER_WRONG("after_wrong"),
    HINT("hint"),
    SHOWN("shown"),
    ;

    companion object {
        fun ofWire(wire: String): CheckpointOutcome? = entries.firstOrNull { it.wire == wire }
    }
}

/** The numbers a run is scored by. The server counts the same way. */
data class LessonCounts(val hints: Int = 0, val shown: Int = 0, val firstTry: Int = 0) {
    val stars: Int get() = max(1, MAX_STARS - hints - shown)

    companion object {
        const val MAX_STARS = 3

        fun of(results: Collection<CheckpointOutcome>): LessonCounts = LessonCounts(
            hints = results.count { it == CheckpointOutcome.HINT },
            shown = results.count { it == CheckpointOutcome.SHOWN },
            firstTry = results.count { it == CheckpointOutcome.FIRST_TRY },
        )
    }
}

object LessonText {
    /** "16.Qb8+" and "16…Nxb8". */
    fun move(step: LessonScript.Step): String = "${(step.ply - 1) / 2 + 1}${if (step.ply % 2 == 1) "." else "…"}${step.san}"

    /** "Morphy's", "Carlos'". */
    fun possessive(name: String): String = if (name.endsWith('s', ignoreCase = true)) "$name'" else "$name's"

    /**
     * The sentence of the last screen: "You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+." With a
     * wrong try it also says that this costs no star.
     */
    fun summary(results: Map<Int, CheckpointOutcome>, script: LessonScript): String {
        val checkpoints = script.steps.filter { it.checkpoint != null }.sortedBy { it.ply }
        fun solved(outcome: CheckpointOutcome) = checkpoints.filter { results[it.ply] == outcome }.map(::move)
        val afterWrong = solved(CheckpointOutcome.AFTER_WRONG)
        val hinted = solved(CheckpointOutcome.HINT)
        val shown = solved(CheckpointOutcome.SHOWN)
        return buildString {
            append("You found ${solved(CheckpointOutcome.FIRST_TRY).size} of ${possessive(script.legend)} ${checkpoints.size} ")
            append(if (checkpoints.size == 1) "move" else "moves").append(" on the first try")
            if (afterWrong.isNotEmpty()) {
                append(" and ${joined(afterWrong)} after ${if (afterWrong.size == 1) "a wrong try" else "wrong tries"}")
                if (hinted.isNotEmpty()) append(',')
            }
            if (hinted.isNotEmpty()) append(if (hinted.size == 1) " and used one hint on ${hinted.single()}" else " and used ${hinted.size} hints")
            if (shown.isNotEmpty()) append("; the coach showed you ${joined(shown)}")
            append('.')
            if (afterWrong.isNotEmpty()) append(" Wrong tries don't cost a star.")
        }
    }

    /** "a", "a and b", "a, b and c". */
    private fun joined(items: List<String>): String =
        if (items.size <= 1) items.firstOrNull().orEmpty() else "${items.dropLast(1).joinToString(", ")} and ${items.last()}"
}
