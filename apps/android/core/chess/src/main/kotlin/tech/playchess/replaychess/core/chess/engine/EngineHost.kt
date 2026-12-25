package tech.playchess.replaychess.core.chess.engine

import kotlinx.coroutines.flow.StateFlow

/**
 * The chess engine of the app: one instance, used by bot games and Practice (`04` section 2.1). `:core:engine` implements
 * it. The contract lives here so that `:core:engine` needs nothing but `:core:chess`.
 *
 * Rules the implementation keeps, so callers do not have to: 16 MB hash, 8 s to start, one search at a time, stop after
 * [EngineRequest.timeLimitMillis], a new engine when no answer comes 5 s after a stop, and freed 60 s after the last
 * [hold] is closed.
 */
interface EngineHost {
    val state: StateFlow<EngineState>

    /**
     * Keeps the engine in memory while a screen may need it, and starts it, so that [state] tells the screen when it is ready.
     * Close it when the screen goes away.
     */
    fun hold(): AutoCloseable

    /**
     * Forgets what was learned from the last game. A search does this by itself when its [EngineRequest.game] is another one.
     * It starts an engine that did not start before: "Retry" calls it.
     *
     * @throws EngineException when the engine does not start
     */
    suspend fun newGame()

    /**
     * Searches off the main thread. Cancelling the coroutine stops the search. An empty list means there is no legal move.
     *
     * @throws EngineException when the engine does not start or hangs
     */
    suspend fun search(request: EngineRequest): List<EngineLine>

    /** Ends the running search early; it returns the best lines so far. */
    fun stop()
}

sealed interface EngineState {
    data object Idle : EngineState

    data object Starting : EngineState

    data object Ready : EngineState

    /** "Engine didn't start." The next search tries again. */
    data object Failed : EngineState
}

/** Every search carries all its settings: nothing is left over from the one before. */
data class EngineRequest(
    /** The position the game started from, never the current one: the engine must see repetitions. */
    val startFen: String,
    /** All moves since [startFen] in UCI, such as `e2e4` or `e7e8q`. */
    val moves: List<String>,
    /** Null: no limit but the time. */
    val nodes: Long? = null,
    val timeLimitMillis: Int = MAX_SEARCH_MILLIS,
    /** How many different first moves to report, 1 to 4. */
    val lines: Int = 1,
    /** Any name for the game, such as its reference. The engine starts afresh with the first search of another game. */
    val game: String = "",
) {
    init {
        require(lines in 1..MAX_LINES) { "lines is $lines, allowed is 1 to $MAX_LINES" }
        require(timeLimitMillis in 1..MAX_SEARCH_MILLIS) { "timeLimitMillis is $timeLimitMillis" }
        require(nodes == null || nodes > 0) { "nodes is $nodes" }
    }

    companion object {
        const val MAX_LINES = 4
        const val MAX_SEARCH_MILLIS = 3_000
    }
}

/** One move and its value for the side to move, best line first. */
data class EngineLine(
    val uci: String,
    /** Moves to mate. Positive: the side to move mates. Null: no mate found, use [centipawns]. */
    val mateIn: Int?,
    val centipawns: Int,
    val depth: Int,
)

class EngineException(message: String, cause: Throwable? = null) : Exception(message, cause)
