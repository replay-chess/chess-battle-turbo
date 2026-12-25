package tech.playchess.replaychess.feature.game.bot

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.game.CheckpointBody
import tech.playchess.replaychess.core.chess.game.CompleteBody
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.CompletedGame
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The person's games against the engine: their journals on this phone, and the ends that the server has yet to hear of. Work
 * that has begun here goes on when the screen of the game is closed.
 */
@Singleton
internal class BotGames @Inject constructor(
    private val api: ApiClient,
    private val engine: EngineHost,
    private val journals: BotJournals,
    private val device: DeviceGames,
    private val auth: AuthProvider,
    private val session: SessionStore,
    private val system: SystemStatus,
    private val clock: ServerClock,
    @AppScope private val scope: CoroutineScope,
) : BotGameLink {
    /** What the server said about games that ended on this phone, for the result card. */
    val completed: Map<String, CompletedGame> get() = answers
    private val answers = mutableStateMapOf<String, CompletedGame>()

    /** Keeps the order of the writes. */
    private val disk = Mutex()
    private val flushing = Mutex()
    private val onScreen = mutableSetOf<String>()
    private val sending = mutableSetOf<String>()
    private var isStarted = false

    /** Sends ends that are still on the phone: when the app starts, somebody signs in, or the network returns. */
    fun start() {
        if (isStarted) return
        isStarted = true
        scope.launch(Dispatchers.Main) {
            combine(session.state, system.online) { state, online -> (state as? SessionState.SignedIn)?.me?.user?.ref?.takeIf { online } }
                .distinctUntilChanged()
                .collect { user -> if (user != null) flush() }
        }
    }

    /** The game with what this phone knows about it. Null when its moves are not legal. */
    suspend fun open(start: BotGameStart, scope: CoroutineScope, now: () -> Long): BotGame? =
        BotGame.open(start, disk.withLock { if (start.isOnServer) journals.read(start.ref) else device.game(start.ref)?.journal }, engine, this, scope, now)

    override fun save(ref: String, journal: BotJournal) = write {
        if (DeviceGames.isDeviceGame(ref)) device.save(ref, journal) else journals.write(ref, journal)
    }

    override fun remove(ref: String) = write { if (DeviceGames.isDeviceGame(ref)) device.remove(ref) else journals.remove(ref) }

    private fun write(work: suspend () -> Unit) {
        // Undispatched: the calls wait for the lock in the order in which they were made.
        scope.launch(Dispatchers.Main.immediate) { disk.withLock { work() } }
    }

    override fun checkpoint(ref: String, body: CheckpointBody) {
        val account = auth.user.value.accountId ?: return
        scope.launch {
            try {
                api.send(PlayApi.checkpoint(ref, body.toModel()).copy(account = account))
            } catch (_: ApiException) {
                // The next one or the end has these moves too.
            }
        }
    }

    override fun deliver(ref: String, body: CompleteBody, onDone: (Delivery) -> Unit) {
        scope.launch(Dispatchers.Main.immediate) {
            val account = auth.user.value.accountId
            if (account == null || !sending.add(ref)) return@launch onDone(Delivery.Failed)
            var result = send(ref, body, account)
            for (pause in RETRIES) {
                if (result != Delivery.Failed) break
                delay(pause)
                result = send(ref, body, account)
            }
            sending.remove(ref)
            onDone(result)
        }
    }

    /** [account]: whose game it is. With somebody else signed in nothing is sent. */
    private suspend fun send(ref: String, body: CompleteBody, account: String): Delivery = try {
        val answer = api.send(PlayApi.complete(ref, body.toModel()).copy(account = account)).data
        if (auth.user.value.accountId == account) answers[ref] = answer
        // The copy for reading without a network still shows a running game.
        scope.launch { fetch(ref) }
        Delivery.Saved
    } catch (e: ApiException) {
        Delivery.of(e.error.status)
    }

    override suspend fun fetch(ref: String): BotGameStart? = try {
        api.send(PlayApi.game(ref).copy(keep = true)).data.toBotGame()
    } catch (_: ApiException) {
        null
    }

    override fun claim(ref: String) {
        onScreen += ref
    }

    override fun release(ref: String) {
        onScreen -= ref
        // An end that did not get through while the screen was open.
        scope.launch(Dispatchers.Main.immediate) { flush() }
    }

    /** The next person on this phone starts with nothing. */
    fun forget() = answers.clear()

    /** One try for each end that waits, and the end of journals that nobody needs any more. */
    suspend fun flush() = flushing.withLock {
        val account = auth.user.value.accountId ?: return@withLock
        for (ref in disk.withLock { journals.refs() }) {
            if (ref in onScreen || ref in sending) continue
            val journal = disk.withLock { journals.read(ref) }
            val end = journal?.pendingComplete
            val isDone = when {
                journal == null || journal.completeAcked -> true
                end != null -> {
                    sending += ref
                    try {
                        send(ref, end, account) != Delivery.Failed
                    } finally {
                        sending -= ref
                    }
                }
                // The server has given up such games.
                else -> journal.updatedAt < clock.nowMillis() - STALE_AFTER
            }
            if (isDone && ref !in onScreen) disk.withLock { journals.remove(ref) }
        }
    }

    private companion object {
        val RETRIES = listOf(1_000L, 4_000L, 15_000L)
        const val STALE_AFTER = 7L * 24 * 3_600_000
    }
}
