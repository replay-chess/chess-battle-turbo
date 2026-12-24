package tech.playchess.replaychess.core.engine

import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import java.util.concurrent.Executors

/** One engine in memory. [NativeEngineHost] makes one call at a time; [stop] and [discard] may come during a call. */
internal interface EngineWorker {
    suspend fun start()

    suspend fun newGame()

    suspend fun search(request: EngineRequest): List<EngineLine>

    /** Ends the search that runs now. A search that has not begun does not notice. */
    fun stop()

    /** Frees the engine as soon as its running call has returned. The worker is of no use after this. */
    fun discard()
}

/** The Chal engine on a thread of its own: a hung search blocks nothing but itself. */
internal class ChalWorker : EngineWorker {
    private val executor = Executors.newSingleThreadExecutor { task -> Thread(task, "chess-engine").apply { isDaemon = true } }
    private val dispatcher = executor.asCoroutineDispatcher()
    private val lock = Any()

    /** 0 before the start and after the end; [lock] keeps [stop] away from an engine that is being freed. */
    private var engine = 0L

    override suspend fun start() = withContext(dispatcher) {
        EngineLibrary.load()
        val created = EngineLibrary.create(HASH_MEGABYTES)
        if (created == 0L) throw EngineException("There is no memory for the engine.")
        synchronized(lock) { engine = created }
    }

    override suspend fun newGame() = withContext(dispatcher) { EngineLibrary.newGame(engine) }

    override suspend fun search(request: EngineRequest): List<EngineLine> = withContext(dispatcher) {
        val ucis = arrayOfNulls<String>(EngineRequest.MAX_LINES)
        val numbers = IntArray(EngineRequest.MAX_LINES * NUMBERS_PER_LINE)
        val count = EngineLibrary.search(
            engine = engine,
            startFen = request.startFen,
            moves = request.moves.joinToString(" "),
            nodes = request.nodes ?: 0,
            millis = request.timeLimitMillis,
            lines = request.lines,
            ucis = ucis,
            numbers = numbers,
        )
        if (count < 0) throw EngineException("The engine cannot read the game (error $count).")
        List(count) { i ->
            val (hasMate, mate, centipawns, depth) = numbers.slice(i * NUMBERS_PER_LINE until (i + 1) * NUMBERS_PER_LINE)
            EngineLine(checkNotNull(ucis[i]), mate.takeIf { hasMate == 1 }, centipawns, depth)
        }
    }

    override fun stop() = synchronized(lock) { if (engine != 0L) EngineLibrary.stop(engine) }

    override fun discard() {
        // The thread does its tasks in order, so this one comes after the running call.
        executor.execute {
            synchronized(lock) {
                if (engine != 0L) EngineLibrary.destroy(engine)
                engine = 0L
            }
        }
        executor.shutdown()
    }

    private companion object {
        const val HASH_MEGABYTES = 16
        const val NUMBERS_PER_LINE = 4
    }
}
