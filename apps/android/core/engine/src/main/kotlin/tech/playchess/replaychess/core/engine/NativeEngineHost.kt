package tech.playchess.replaychess.core.engine

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.engine.EngineState
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject

/** The one engine of the app, with the rules of `docs/native/analysis/04-chess-engine-logic.md` section 2.1. */
internal class NativeEngineHost(private val scope: CoroutineScope, private val newWorker: () -> EngineWorker) : EngineHost {
    @Inject
    constructor() : this(CoroutineScope(SupervisorJob() + Dispatchers.Default), ::ChalWorker)

    /** An engine from its start until it is given up. */
    private inner class Slot {
        val worker = newWorker()

        /** The game of the last search; null while the engine knows none. */
        var game: String? = null

        val started: Deferred<Result<Unit>> = scope.async {
            runCatching { worker.start() }.onSuccess {
                synchronized(lock) { if (slot === this@Slot) mutableState.value = EngineState.Ready }
            }
        }
    }

    private val mutableState = MutableStateFlow<EngineState>(EngineState.Idle)
    override val state: StateFlow<EngineState> = mutableState.asStateFlow()

    /** One call to the engine at a time. */
    private val turn = Mutex()

    /** Guards the four fields below. */
    private val lock = Any()
    private var slot: Slot? = null
    private var holds = 0
    private var idleTimer: Job? = null
    private var stopSignal: CompletableDeferred<Unit>? = null

    override fun hold(): AutoCloseable {
        synchronized(lock) {
            holds++
            idleTimer?.cancel()
        }
        scope.launch {
            try {
                inTurn { if (synchronized(lock) { holds > 0 }) ready() }
            } catch (_: EngineException) {
                // [state] says so, and the next search tries again.
            }
        }
        val isOpen = AtomicBoolean(true)
        return AutoCloseable {
            if (isOpen.compareAndSet(true, false)) {
                synchronized(lock) {
                    holds--
                    freeWhenIdle()
                }
            }
        }
    }

    override suspend fun newGame() = inTurn {
        val slot = ready()
        slot.worker.newGame()
        slot.game = null
    }

    override suspend fun search(request: EngineRequest): List<EngineLine> = inTurn {
        val signal = CompletableDeferred<Unit>()
        synchronized(lock) { stopSignal = signal }
        try {
            val slot = ready()
            if (slot.game != null && slot.game != request.game) slot.worker.newGame()
            slot.game = request.game
            ask(slot, request, signal)
        } finally {
            synchronized(lock) { stopSignal = null }
        }
    }

    override fun stop() {
        synchronized(lock) { stopSignal }?.complete(Unit)
    }

    private suspend fun <T> inTurn(block: suspend () -> T): T = turn.withLock {
        synchronized(lock) { idleTimer?.cancel() }
        try {
            block()
        } finally {
            synchronized(lock) { freeWhenIdle() }
        }
    }

    /** Call it with [lock]. A search without a hold does not keep the engine forever either. */
    private fun freeWhenIdle() {
        idleTimer?.cancel()
        if (holds > 0) return
        idleTimer = scope.launch {
            delay(IDLE_MILLIS)
            turn.withLock {
                val idle = synchronized(lock) { if (holds == 0) slot else null }
                if (idle != null) giveUp(idle, EngineState.Idle)
            }
        }
    }

    /** The running engine, or a new one. */
    private suspend fun ready(): Slot {
        val current = synchronized(lock) {
            slot ?: Slot().also {
                slot = it
                mutableState.value = EngineState.Starting
            }
        }
        val result = withTimeoutOrNull(START_MILLIS) { current.started.await() }
        if (result?.isSuccess == true) return current
        giveUp(current, EngineState.Failed)
        throw EngineException("The engine didn’t start.", result?.exceptionOrNull())
    }

    private fun giveUp(old: Slot, next: EngineState) {
        synchronized(lock) {
            if (slot === old) slot = null
            mutableState.value = next
        }
        old.worker.discard()
    }

    private suspend fun ask(slot: Slot, request: EngineRequest, signal: CompletableDeferred<Unit>): List<EngineLine> {
        // In the scope of the host: the caller may leave, the engine still has to be stopped.
        val answer = scope.async { runCatching { slot.worker.search(request) } }
        try {
            withTimeoutOrNull(request.timeLimitMillis.toLong()) {
                select {
                    answer.onJoin {}
                    signal.onJoin {}
                }
            }
            return end(slot, answer).getOrElse { throw it as? EngineException ?: EngineException("The engine failed.", it) }
        } catch (e: CancellationException) {
            withContext(NonCancellable) { end(slot, answer) }
            throw e
        }
    }

    /**
     * The answer, with a stop if there is none yet. The engine forgets a stop that comes before its search has begun, so it is
     * told again until it answers. One that stays silent is given up; the next search gets a new one.
     */
    private suspend fun end(slot: Slot, answer: Deferred<Result<List<EngineLine>>>): Result<List<EngineLine>> {
        withTimeoutOrNull(HANG_MILLIS) {
            while (!answer.isCompleted) {
                slot.worker.stop()
                withTimeoutOrNull(STOP_AGAIN_MILLIS) { answer.join() }
            }
        }
        if (answer.isCompleted) return answer.await()
        giveUp(slot, EngineState.Idle)
        return Result.failure(EngineException("The engine does not answer."))
    }

    internal companion object {
        const val START_MILLIS = 8_000L
        const val HANG_MILLIS = 5_000L
        const val IDLE_MILLIS = 60_000L
        const val STOP_AGAIN_MILLIS = 20L
    }
}
