package tech.playchess.replaychess.core.engine

/** `librcengine.so`: the calls of `packages/native-engine/engine/include`. Only [ChalWorker] and the tests use it. */
internal object EngineLibrary {
    /** Reads the library from the disk the first time: not on the main thread. Every other call needs it. */
    fun load() = System.loadLibrary("rcengine")

    /** For example `arm64-v8a clang 19.0.1`. */
    external fun buildInfo(): String

    /** The same text as in the ladder of the bots, such as `chal-2.0.0-rc1`. */
    external fun version(): String

    /** An engine, or 0 when there is no memory for it. */
    external fun create(hashMegabytes: Int): Long

    /** Only after its last search has returned. */
    external fun destroy(engine: Long)

    external fun newGame(engine: Long)

    /** For any thread. It ends the search that runs now and does nothing to one that starts later. */
    external fun stop(engine: Long)

    /**
     * Blocks until the search ends. [nodes] 0 is no limit.
     *
     * @param ucis gets the moves, 4 places
     * @param numbers gets four numbers for each move: 1 for a mate or 0, the moves to mate, the centipawns, the depth
     * @return how many moves, or a number below 0 for a position or a move that cannot be read
     */
    external fun search(
        engine: Long,
        startFen: String,
        moves: String,
        nodes: Long,
        millis: Int,
        lines: Int,
        ucis: Array<String?>,
        numbers: IntArray,
    ): Int

    external fun lastNodes(engine: Long): Long

    external fun perft(engine: Long, fen: String, depth: Int): Long

    /** Plays 100 fixed searches, about a second: false when this build of the engine plays other moves than the rest. */
    external fun isBenchRight(): Boolean
}
