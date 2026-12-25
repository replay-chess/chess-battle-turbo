package tech.playchess.replaychess.core.realtime.connection

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.transport.SocketPacket
import tech.playchess.replaychess.core.realtime.transport.SocketTransport
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.flag
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.random.Random

/**
 * The one connection to the socket server: when to connect, with which token, and what to do when it breaks (`03` sections 2.3,
 * 4 and 20; port of `apps/web/lib/realtime/connection.ts`).
 *
 * All state belongs to [scope], whose dispatcher runs one task at a time. Everything from outside goes through `launch`, which
 * keeps the order of the calls.
 */
internal class RealtimeConnection(
    private val transport: SocketTransport,
    private val tokens: SocketTokens,
    private val clock: ServerClock,
    private val phone: PhoneState,
    /** Who is signed in, or null. Another person needs another connection. */
    account: Flow<String?>,
    /** `android-1.0.0(1)`, for the logs of the server. */
    private val build: String,
    override val scope: CoroutineScope,
    private val random: Random = Random.Default,
) : RealtimeHub {
    private val statuses = MutableStateFlow(RealtimeStatus.Idle)
    private val auths = MutableStateFlow<RealtimeAuth>(RealtimeAuth.Ok)
    private val resyncs = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    private val listeners = CopyOnWriteArraySet<RealtimeHub.Listener>()
    private val holds = mutableListOf<RealtimeHold>()

    private var member: String? = null
    private val isSignedIn: Boolean get() = member != null
    private var token: SocketToken? = null
    private var userFeed = UserFeed()

    /** The connection that exists or is being made. */
    private var session: Session? = null

    /** The server refuses this version: never try again in this run of the app. */
    private var isTooOld = false
    private var failures = 0
    private var retry: Job? = null
    private var refresh: Job? = null

    /** Asks for a new token every few seconds after the server refused one. */
    private var recovery: Job? = null
    private var recovered: Job? = null

    override val status: StateFlow<RealtimeStatus> = statuses.asStateFlow()
    override val auth: StateFlow<RealtimeAuth> = auths.asStateFlow()
    override val resync: SharedFlow<Unit> = resyncs.asSharedFlow()
    override val foreground: StateFlow<Boolean> get() = phone.foreground

    init {
        scope.launch { account.distinctUntilChanged().collect(::onAccount) }
        scope.launch { phone.network.drop(1).collect(::onNetwork) }
        scope.launch { phone.foreground.collect { if (it) onForeground() else onBackground() } }
    }

    // What the rest of the app uses.

    override fun hold(reason: RealtimeHold): AutoCloseable {
        scope.launch {
            holds += reason
            connect()
        }
        val released = AtomicBoolean()
        return AutoCloseable {
            if (released.compareAndSet(false, true)) {
                scope.launch {
                    holds -= reason
                    if (!isWanted) disconnect()
                }
            }
        }
    }

    override fun listen(listener: RealtimeHub.Listener): AutoCloseable {
        listeners += listener
        return AutoCloseable { listeners -= listener }
    }

    override fun events(name: String): Flow<JsonObject> {
        val wanted = name
        return callbackFlow {
            val subscription = listen(
                object : RealtimeHub.Listener {
                    override fun onEvent(name: String, payload: JsonObject) {
                        if (name == wanted) trySend(payload)
                    }
                },
            )
            awaitClose(subscription::close)
        }.buffer(Channel.UNLIMITED)
    }

    override fun onEveryConnect(join: suspend () -> Unit): AutoCloseable {
        val subscription = listen(
            object : RealtimeHub.Listener {
                override fun onConnected() {
                    scope.launch { join() }
                }
            },
        )
        scope.launch { if (statuses.value == RealtimeStatus.Live) join() }
        return subscription
    }

    override suspend fun command(name: String, payload: JsonObject, timeoutMillis: Long): CommandResult =
        suspendCancellableCoroutine { waiting ->
            scope.launch { request(name, payload, timeoutMillis) { if (waiting.isActive) waiting.resume(it) } }
        }

    override fun request(name: String, payload: JsonObject, timeoutMillis: Long, onResult: (CommandResult) -> Unit) {
        val live = session?.takeIf { it.isLive && statuses.value == RealtimeStatus.Live }
        if (live == null) onResult(NOT_CONNECTED) else live.request(name, payload, timeoutMillis, onResult)
    }

    override suspend fun renewToken(): Boolean {
        val fresh = (fetchToken() as? SocketTokens.Answer.Token)?.value ?: return false
        armRefresh()
        return handOver(fresh)
    }

    // When to be connected.

    /** In the background only a hold that must not break keeps the socket: the server sends pushes to those who are away. */
    private val isWanted: Boolean
        get() = isSignedIn && !isTooOld && if (phone.foreground.value) holds.isNotEmpty() else holds.any { it.critical }

    /** Connects at once, unless there is a connection, nobody needs one or the phone has no network. */
    private fun connect() {
        if (!isWanted || session != null || recovery != null) return
        retry?.cancel()
        if (phone.network.value == null) return show(RealtimeStatus.Offline)
        if (statuses.value == RealtimeStatus.Idle) {
            show(RealtimeStatus.Connecting)
        } else if (statuses.value != RealtimeStatus.Connecting && statuses.value != RealtimeStatus.Unauthorized) {
            show(RealtimeStatus.Reconnecting)
        }
        session = Session().also(Session::start)
    }

    /** Nobody needs the socket. */
    private fun disconnect() {
        retry?.cancel()
        refresh?.cancel()
        recovery?.cancel()
        recovery = null
        failures = 0
        val open = session
        session = null
        if (auths.value !is RealtimeAuth.Failed) setAuth(RealtimeAuth.Ok)
        show(RealtimeStatus.Idle)
        open?.end(goodbye = true)
    }

    /** The connection is gone, or was never made. */
    private fun onLost(lost: Session, backOff: Boolean = true) {
        if (session !== lost) return
        session = null
        refresh?.cancel()
        if (statuses.value != RealtimeStatus.Unauthorized) {
            val isFirst = statuses.value == RealtimeStatus.Connecting && !lost.wasLive
            show(
                when {
                    phone.network.value == null -> RealtimeStatus.Offline
                    isFirst -> RealtimeStatus.Connecting
                    else -> RealtimeStatus.Reconnecting
                },
            )
        }
        lost.end(goodbye = false)
        if (backOff) retryLater() else connect()
    }

    private fun retryLater() {
        val step = (FIRST_RETRY shl minOf(failures, MAX_DOUBLINGS)).coerceAtMost(LAST_RETRY)
        failures++
        retry?.cancel()
        retry = scope.launch {
            delay((step * (0.5 + random.nextDouble())).toLong().coerceAtMost(LAST_RETRY))
            connect()
        }
    }

    override suspend fun leave() = scope.async { onAccount(null) }.await()

    private fun onAccount(account: String?) {
        if (member == account) return
        val wasSignedIn = isSignedIn
        member = account
        if (wasSignedIn) {
            token = null
            userFeed = UserFeed()
            setAuth(RealtimeAuth.Ok)
            disconnect()
            for (listener in listeners) listener.onSignedOut()
        }
        if (account != null) connect()
    }

    private fun onNetwork(network: Long?) {
        val open = session
        when {
            !isWanted -> Unit
            network == null -> show(RealtimeStatus.Offline)
            // The same network came back before the socket noticed.
            open != null && open.isLive && open.network == network -> show(RealtimeStatus.Live)
            else -> reconnectNow()
        }
    }

    private fun onForeground() {
        val open = session
        if (open != null && open.isSilent()) reconnectNow() else connect()
    }

    private fun onBackground() {
        if (!isWanted) disconnect()
    }

    /** What there is belongs to another network or died while the phone slept: start again without waiting. */
    private fun reconnectNow() {
        failures = 0
        val old = session
        if (old == null) connect() else onLost(old, backOff = false)
    }

    // The token.

    private suspend fun usableToken(): SocketTokens.Answer {
        val current = token
        val usable = current != null && current.expiresAt - REFRESH_BEFORE_SECONDS > clock.nowMillis() / 1000
        return if (current != null && usable) SocketTokens.Answer.Token(current) else fetchToken()
    }

    private suspend fun fetchToken(): SocketTokens.Answer = tokens.fetch().also { answer ->
        if (answer is SocketTokens.Answer.Token && isSignedIn) token = answer.value
    }

    /** A live connection outlives its token, but the server learns a new membership only from a new one. */
    private fun armRefresh() {
        val current = token ?: return
        refresh?.cancel()
        refresh = scope.launch {
            val wait = (current.expiresAt - REFRESH_BEFORE_SECONDS) * 1000 - clock.nowMillis()
            delay(wait.coerceAtLeast(SHORTEST_REFRESH))
            (fetchToken() as? SocketTokens.Answer.Token)?.let { handOver(it.value) }
            armRefresh()
        }
    }

    private suspend fun handOver(token: SocketToken): Boolean = suspendCancellableCoroutine { waiting ->
        request("session:refresh_token", json("token" to token.token)) { answer ->
            if (waiting.isActive) waiting.resume(answer is CommandResult.Ok)
        }
    }

    /** The sign-in does not work now: ask for a new token every 3 seconds, for two minutes. A running game stays on the screen. */
    private fun recoverSignIn(lost: Session) {
        if (session !== lost) return
        session = null
        token = null
        show(RealtimeStatus.Unauthorized)
        lost.end(goodbye = false)
        val since = (auths.value as? RealtimeAuth.Refreshing)?.since ?: clock.nowMillis()
        retry?.cancel()
        recovery?.cancel()
        recovery = scope.launch {
            while (clock.nowMillis() - since < SIGN_IN_RETRY_FOR) {
                setAuth(RealtimeAuth.Refreshing(retryAt = clock.nowMillis() + SIGN_IN_RETRY_EVERY, since = since))
                delay(SIGN_IN_RETRY_EVERY)
                when (fetchToken()) {
                    is SocketTokens.Answer.Token -> {
                        recovery = null
                        return@launch connect()
                    }
                    SocketTokens.Answer.UpgradeRequired -> return@launch refuse()
                    SocketTokens.Answer.Refused, SocketTokens.Answer.Unavailable -> Unit
                }
            }
            recovery = null
            setAuth(RealtimeAuth.Failed)
        }
    }

    private fun refuse() {
        isTooOld = true
        recovery = null
        val open = session
        session = null
        setAuth(RealtimeAuth.Ok)
        show(RealtimeStatus.UpgradeRequired)
        open?.end(goodbye = false)
    }

    private fun show(status: RealtimeStatus) {
        if (statuses.value == status) return
        statuses.value = status
        for (listener in listeners) listener.onStatus(status)
    }

    private fun setAuth(auth: RealtimeAuth) {
        recovered?.cancel()
        auths.value = auth
    }

    private fun onLive(live: Session) {
        failures = 0
        when (auths.value) {
            is RealtimeAuth.Refreshing -> {
                setAuth(RealtimeAuth.Recovered(until = clock.nowMillis() + SHOW_RECOVERED_FOR))
                recovered = scope.launch {
                    delay(SHOW_RECOVERED_FOR)
                    auths.value = RealtimeAuth.Ok
                }
            }
            RealtimeAuth.Failed -> setAuth(RealtimeAuth.Ok)
            else -> Unit
        }
        show(RealtimeStatus.Live)
        armRefresh()
        for (listener in listeners) if (session === live) listener.onConnected()
    }

    private fun onEvent(name: String, payload: JsonObject) {
        if (name == HELLO) {
            val bootId = payload.text("bootId") ?: return
            if (userFeed.onHello(bootId, payload.number("useq") ?: 0)) resyncs.tryEmit(Unit)
            // The greeting set the clock: only now is it certain how long the token lives.
            armRefresh()
        }
        payload.number("useq")?.let(userFeed::onEvent)
        for (listener in listeners) listener.onEvent(name, payload)
    }

    /** One connection, from the first byte to the last. After [end] it does nothing any more. */
    private inner class Session : SocketTransport.Listener {
        private val answers = mutableMapOf<Int, Waiting>()
        private val jobs = mutableListOf<Job>()
        private val incoming = Channel<String?>(Channel.UNLIMITED)
        private var link: SocketTransport.Link? = null
        private var nextAck = 0
        private var silence: Job? = null
        private var silenceLimit = DEFAULT_SILENCE
        private var heardAt = clock.deviceMillis()
        private var connectedAt = 0L
        private var askedAt = 0L

        val network: Long? = phone.network.value
        var isLive = false
            private set
        var wasLive = false
            private set

        fun start() {
            // One reader takes the frames in the order in which they came in.
            jobs += scope.launch {
                for (frame in incoming) if (frame == null) onLost(this@Session, backOff = true) else onPacket(SocketPacket.decode(frame))
            }
            jobs += scope.launch {
                when (usableToken()) {
                    is SocketTokens.Answer.Token -> {
                        link = transport.open(this@Session)
                        delay(CONNECT_TIMEOUT)
                        if (!isLive) onLost(this@Session)
                    }
                    SocketTokens.Answer.Refused -> recoverSignIn(this@Session)
                    SocketTokens.Answer.UpgradeRequired -> refuse()
                    SocketTokens.Answer.Unavailable -> onLost(this@Session)
                }
            }
        }

        override fun onFrame(frame: String) {
            incoming.trySend(frame)
        }

        override fun onClosed() {
            incoming.trySend(null)
        }

        private fun onPacket(packet: SocketPacket) {
            when (packet) {
                is SocketPacket.Open -> {
                    silenceLimit = packet.pingInterval + packet.pingTimeout
                    listenForSilence()
                    askedAt = clock.deviceMillis()
                    // The current token, not the one of the first connection.
                    link?.send(SocketPacket.connect(json("token" to token?.token, "proto" to PROTOCOL, "build" to build)))
                }
                SocketPacket.Ping -> {
                    listenForSilence()
                    link?.send(SocketPacket.PONG)
                }
                SocketPacket.Connected -> {
                    isLive = true
                    wasLive = true
                    connectedAt = clock.deviceMillis()
                    onLive(this)
                }
                is SocketPacket.Refused -> when (packet.code) {
                    SocketErrorCode.UNAUTHORIZED -> recoverSignIn(this)
                    SocketErrorCode.UPGRADE_REQUIRED -> refuse()
                    else -> onLost(this)
                }
                SocketPacket.Disconnected -> {
                    // The server ended the session, for example because the token was revoked: come back with a new one. A server
                    // that does this again and again must not be asked again and again.
                    token = null
                    onLost(this, backOff = clock.deviceMillis() - connectedAt < SHORT_SESSION)
                }
                SocketPacket.Close -> onLost(this)
                is SocketPacket.Event -> {
                    if (packet.name == HELLO) {
                        packet.payload.number("serverNow")?.let { clock.seed(askedAt, clock.deviceMillis(), it) }
                    }
                    onEvent(packet.name, packet.payload)
                }
                is SocketPacket.Ack -> answers.remove(packet.id)?.let { waiting ->
                    waiting.timeout.cancel()
                    waiting.onResult(resultOf(packet.payload))
                }
                SocketPacket.Unknown -> Unit
            }
        }

        fun request(name: String, payload: JsonObject, timeoutMillis: Long, onResult: (CommandResult) -> Unit) {
            val id = nextAck++
            val timeout = scope.launch {
                delay(timeoutMillis)
                answers.remove(id)?.onResult?.invoke(TIMED_OUT)
            }
            answers[id] = Waiting(timeout, onResult)
            link?.send(SocketPacket.event(name, payload, id))
        }

        private fun listenForSilence() {
            heardAt = clock.deviceMillis()
            silence?.cancel()
            silence = scope.launch {
                delay(silenceLimit)
                onLost(this@Session)
            }
        }

        /** No ping for so long that the server has given up on us. A phone that slept did not count the time itself. */
        fun isSilent(): Boolean = clock.deviceMillis() - heardAt >= silenceLimit

        fun end(goodbye: Boolean) {
            if (goodbye && isLive) link?.send(SocketPacket.DISCONNECT)
            isLive = false
            link?.close()
            link = null
            incoming.cancel()
            silence?.cancel()
            val open = answers.values.toList()
            answers.clear()
            for (waiting in open) {
                waiting.timeout.cancel()
                waiting.onResult(NOT_CONNECTED)
            }
            // Last: this may be one of them.
            jobs.forEach(Job::cancel)
        }
    }

    private class Waiting(val timeout: Job, val onResult: (CommandResult) -> Unit)

    private companion object {
        const val HELLO = "session:hello"
        const val PROTOCOL = 2
        const val REFRESH_BEFORE_SECONDS = 120L
        const val SHORTEST_REFRESH = 5_000L
        const val CONNECT_TIMEOUT = 10_000L
        const val DEFAULT_SILENCE = 18_000L
        const val FIRST_RETRY = 500L
        const val LAST_RETRY = 5_000L
        const val MAX_DOUBLINGS = 4
        const val SHORT_SESSION = 5_000L
        const val SIGN_IN_RETRY_EVERY = 3_000L
        const val SIGN_IN_RETRY_FOR = 120_000L
        const val SHOW_RECOVERED_FOR = 3_000L

        val NOT_CONNECTED = CommandResult.Failed(CommandResult.NOT_CONNECTED)
        val TIMED_OUT = CommandResult.Failed(CommandResult.TIMEOUT)

        fun resultOf(answer: JsonObject): CommandResult =
            if (answer.flag("ok")) CommandResult.Ok(answer) else CommandResult.Failed(answer.text("code") ?: SocketErrorCode.INTERNAL, answer)
    }
}
