package tech.playchess.replaychess.core.chess.train

/** The four buttons of the spaced repetition. */
enum class TrainGrade(val wire: String) {
    AGAIN("again"),
    HARD("hard"),
    GOOD("good"),
    EASY("easy"),
    ;

    companion object {
        fun ofWire(wire: String): TrainGrade? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * How an item was solved. The suggested grade, the honest score and the streak follow from it. The server uses the same
 * rules (`packages/chess-training/src/grade.ts`), so what the app shows is what the server stores.
 */
data class SolveFlags(
    /** The solution was shown. */
    val shown: Boolean = false,
    /** Wrong moves played. */
    val wrongs: Int = 0,
    /** Hint steps used, 0 to 2. */
    val hints: Int = 0,
    /** A review position was solved with a good move that is not the engine's best. */
    val acceptedNonBest: Boolean = false,
) {
    val isStreakReset: Boolean get() = shown || wrongs > 0

    val isFirstTry: Boolean get() = !isStreakReset && hints == 0

    val suggested: TrainGrade
        get() = when {
            isStreakReset -> TrainGrade.AGAIN
            hints > 0 -> TrainGrade.HARD
            else -> TrainGrade.GOOD
        }

    /** What the puzzle rating counts: 1, 0.5 or 0. It never depends on the grade the player picks. */
    val score: Double
        get() = when {
            isStreakReset -> 0.0
            hints > 0 -> 0.5
            else -> 1.0
        }

    fun streakAfter(streak: Int): Int = when {
        isStreakReset -> 0
        hints > 0 -> streak
        else -> streak + 1
    }

    /** The line under the grade buttons. [bestSan] is the engine's move, for [acceptedNonBest]. */
    fun note(bestSan: String? = null): String = when {
        shown -> "You saw the solution, so Again is suggested: it comes back in under 10 minutes."
        wrongs == 1 -> "One wrong try, so Again is suggested."
        wrongs > 1 -> "$wrongs wrong tries, so Again is suggested."
        hints > 0 -> "Solved with a hint, so Hard is suggested."
        acceptedNonBest && bestSan != null -> "Good enough. The engine's best was $bestSan."
        else -> "Solved first time. Pick Easy if it felt instant."
    }
}

/** An item graded Again comes back once in the same session. The server puts its copy in the same place, with the same id. */
object Requeue {
    /** A session never holds more items. */
    const val MAX_ITEMS = 40

    private const val OFFSET = 4

    /** Three items later, or at the end when fewer are left. */
    fun indexAfter(index: Int, size: Int): Int = minOf(index + OFFSET, size)

    fun copyId(itemId: String): String = itemId + "b"

    /**
     * [items] with the second pass of the one at [index], which [copy] makes from the item and its new id. The same list comes
     * back when there is nothing to add: the item is a second pass itself, its copy is there already, or the list is full.
     */
    fun <T> afterAgain(
        items: List<T>,
        index: Int,
        idOf: (T) -> String,
        isSecondPass: (T) -> Boolean,
        copy: (item: T, id: String) -> T,
    ): List<T> {
        val item = items.getOrNull(index) ?: return items
        val id = copyId(idOf(item))
        if (isSecondPass(item) || items.size >= MAX_ITEMS || items.any { idOf(it) == id }) return items
        return items.toMutableList().apply { add(indexAfter(index, size), copy(item, id)) }
    }

    fun afterAgain(items: List<Exercise>, index: Int): List<Exercise> =
        afterAgain(items, index, Exercise::id, Exercise::isSecondPass) { item, id -> item.copy(id = id, isSecondPass = true, copyOf = item.id) }
}
