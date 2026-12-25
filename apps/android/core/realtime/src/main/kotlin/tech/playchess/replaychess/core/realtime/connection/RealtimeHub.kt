package tech.playchess.replaychess.core.realtime.connection

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus

/**
 * The socket for the games, the queue and the arenas of this module. A move of the opponent and the answer to our own move must
 * reach a game in the order of the wire. That is why everything here runs on [scope], one thing at a time: listeners are called
 * on it, and [request] and [renewToken] must be called on it.
 */
internal interface RealtimeHub : Realtime {
    /** Lives as long as the process. Its dispatcher runs one task at a time, in order. */
    val scope: CoroutineScope

    val foreground: StateFlow<Boolean>

    /**
     * After a reconnect that may have lost events for this user (`03` section 5.3): load again what depends on them. Analysis
     * progress, imports, the entitlement and challenges are never repeated by the server.
     */
    val resync: SharedFlow<Unit>

    fun listen(listener: Listener): AutoCloseable

    interface Listener {
        fun onStatus(status: RealtimeStatus) = Unit

        /** The socket is live: join the rooms again. Comes right after [onStatus]. */
        fun onConnected() = Unit

        fun onEvent(name: String, payload: JsonObject) = Unit

        /** Nobody is signed in any more: forget what belongs to the member. */
        fun onSignedOut() = Unit
    }

    /** Like [command]; [onResult] is called in order with the events. It is called at once when the socket is not live. */
    fun request(
        name: String,
        payload: JsonObject,
        timeoutMillis: Long = Realtime.COMMAND_TIMEOUT_MILLIS,
        onResult: (CommandResult) -> Unit = {},
    )

    /** The account leaves this phone: closes the connection and stays away until somebody else signs in. */
    suspend fun leave()

    /** Fetches a new token and gives it to the server, which then knows the current membership and ratings. */
    suspend fun renewToken(): Boolean
}
