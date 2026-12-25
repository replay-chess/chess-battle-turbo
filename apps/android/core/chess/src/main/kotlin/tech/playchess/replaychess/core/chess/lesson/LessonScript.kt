package tech.playchess.replaychess.core.chess.lesson

import tech.playchess.replaychess.core.chess.rules.Side

/** What the player needs of a legend lesson: the moves from [startPly] to [endPly] of a famous game, with words. */
data class LessonScript(
    /** "Morphy". */
    val legend: String,
    val side: Side,
    /** The board starts after this many plies of the game. */
    val startPly: Int,
    val endPly: Int,
    val startFen: String,
    /** The plies after [startPly] up to [endPly], in order. */
    val steps: List<Step>,
    val intro: String,
    val outro: String,
    val contentVersion: Int,
) {
    data class Step(
        /** 1 is White's first move of the game. */
        val ply: Int,
        val san: String,
        val uci: String,
        /** After the move. */
        val fen: String,
        val narration: String? = null,
        val checkpoint: Checkpoint? = null,
    )

    /** The player finds this move of the legend. */
    data class Checkpoint(
        val prompt: String,
        val hint: String,
        val correctText: String,
        /** "best", "brilliant" or "great_find". */
        val badge: String,
        /** Other moves that count, in UCI. */
        val alsoAccept: List<String> = emptyList(),
    )

    val checkpointPlies: List<Int> = steps.filter { it.checkpoint != null }.map { it.ply }.sorted()

    /** Null outside of the lesson. */
    fun stepAt(ply: Int): Step? = steps.getOrNull(ply - startPly - 1)?.takeIf { it.ply == ply } ?: steps.firstOrNull { it.ply == ply }

    /** The position after [ply] plies of the game. */
    fun fenAt(ply: Int): String = if (ply <= startPly) startFen else stepAt(ply)?.fen ?: startFen

    /**
     * Where to go on after [ply]: at the question of the first checkpoint after it, or at [ply] itself after the last one. So
     * the player comes back to the question they left, however old the saved ply is.
     */
    fun resumePly(ply: Int): Int = checkpointPlies.firstOrNull { it > ply }?.let { it - 1 }?.takeIf { it < endPly } ?: ply
}

/** What the server knows of an unfinished run. */
data class LessonResume(
    /** The last saved ply; null when the run was opened only. */
    val ply: Int?,
    /** The checkpoints solved in that run, by ply. */
    val results: Map<Int, CheckpointOutcome> = emptyMap(),
) {
    companion object {
        /**
         * Null for a fresh start. A finished lesson has a saved ply only when a second run was left in the middle. New content
         * starts over.
         */
        fun of(
            isInProgress: Boolean,
            isCompleted: Boolean,
            lastPly: Int?,
            contentVersion: Int,
            results: Map<Int, CheckpointOutcome>,
            script: LessonScript,
        ): LessonResume? {
            val isReplay = isCompleted && lastPly != null
            return if ((isInProgress || isReplay) && contentVersion == script.contentVersion) LessonResume(lastPly, results) else null
        }
    }
}
