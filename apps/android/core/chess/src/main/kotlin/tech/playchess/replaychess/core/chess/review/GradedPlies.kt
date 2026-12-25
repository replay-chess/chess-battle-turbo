package tech.playchess.replaychess.core.chess.review

/** What the server has found out so far about a game. It grows while the analysis runs. */
data class GradedPlies(
    /** The first [graded] plies have a grade. */
    val graded: Int,
    val total: Int,
    /** From White's side: entry k is the position after k plies. */
    val evals: List<Int>,
    /** The best move at each ply, in UCI, with spaces; "-" is unknown. */
    val best: String,
    /** One letter for each ply, see [MoveGrade.decode]. */
    val grades: String,
) {
    private val bestMoves by lazy(LazyThreadSafetyMode.PUBLICATION) { MoveCode.decodeWords(best) }

    /** Null while [ply] has no grade. The first ply is 0. */
    fun gradeAt(ply: Int): MoveGrade? = if (ply in 0 until graded) grades.getOrNull(ply)?.let(MoveGrade::ofLetter) else null

    /** The evaluation after [plies] plies; null while it is not known. */
    fun evalAt(plies: Int): StoredEval? = if (plies in 0..graded) evals.getOrNull(plies)?.let(::StoredEval) else null

    /** The engine's move instead of [ply], in UCI. */
    fun bestAt(ply: Int): String? = if (ply in 0 until graded) bestMoves.getOrNull(ply) else null

    /**
     * With the news of the socket. The same object when [delta] does not fit, see [GradeDelta.fit]. After this the analysis is
     * running, whatever was known before.
     */
    fun with(delta: GradeDelta): GradedPlies {
        if (delta.fit(this) != DeltaFit.APPLY) return this
        return GradedPlies(
            graded = delta.graded,
            total = delta.total,
            evals = splice(evals, delta.from, delta.evals, 0),
            best = splice(MoveCode.words(best), delta.from, MoveCode.words(delta.best), "-").joinToString(" "),
            grades = splice(grades.toList(), delta.from, delta.grades.toList(), '.').joinToString(""),
        )
    }

    private fun <T> splice(old: List<T>, from: Int, new: List<T>, filler: T): List<T> =
        List(maxOf(old.size, from + new.size)) { new.getOrNull(it - from) ?: old.getOrNull(it) ?: filler }
}

enum class DeltaFit {
    APPLY,

    /** Nothing new. */
    STALE,

    /** Plies are missing between: load the review again. */
    GAP,

    /** Nothing is running that could grow. */
    CLOSED,
}

/** One `analysis:progress` of the socket: [evals], [best] and [grades] start at ply [from]. */
data class GradeDelta(
    val from: Int,
    val graded: Int,
    val total: Int,
    val evals: List<Int>,
    val best: String,
    val grades: String,
) {
    /** [isFinal]: the analysis is done, or was skipped. */
    fun fit(known: GradedPlies?, isFinal: Boolean = false): DeltaFit = when {
        known == null || isFinal -> DeltaFit.CLOSED
        graded <= known.graded -> DeltaFit.STALE
        from !in 0..known.graded -> DeltaFit.GAP
        else -> DeltaFit.APPLY
    }
}
