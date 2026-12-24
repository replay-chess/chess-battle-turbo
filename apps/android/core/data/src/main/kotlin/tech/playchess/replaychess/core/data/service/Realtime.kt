package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject

/**
 * The socket (`03` section 4). `:core:realtime` implements it and builds the game, queue and arena logic on top. Screens use
 * those; they need this interface for the connection state and for holds.
 */
interface Realtime {
    val status: StateFlow<RealtimeStatus>
    val auth: StateFlow<RealtimeAuth>

    /** The socket is connected while at least one hold is open. Close it when the need ends. */
    fun hold(reason: RealtimeHold): AutoCloseable

    /** Every event with this name, such as `game:move`. Nothing is replayed to a new collector. */
    fun events(name: String): Flow<JsonObject>

    /** Emits and waits for the answer. Only sent while [RealtimeStatus.Live]; it is never queued. */
    suspend fun command(name: String, payload: JsonObject, timeoutMillis: Long = COMMAND_TIMEOUT_MILLIS): CommandResult

    /** Runs [join] now if the socket is live, and again after every reconnect, until closed. */
    fun onEveryConnect(join: suspend () -> Unit): AutoCloseable

    companion object {
        const val COMMAND_TIMEOUT_MILLIS = 5_000L
    }
}

enum class RealtimeStatus {
    /** Nobody needs the socket. */
    Idle,
    Connecting,
    Live,
    Reconnecting,

    /** The phone has no network. */
    Offline,
    Unauthorized,

    /** The server refuses this version of the protocol: ask for an app update. */
    UpgradeRequired,
}

/** [critical]: the socket stays up in the background as long as the system allows. */
enum class RealtimeHold(val critical: Boolean = false) {
    User,
    Game(critical = true),
    Queue(critical = true),
    Lobby,
    Activation(critical = true),
    Review,
    ArenaSearch(critical = true),
}

/** The sign-in chip of a running game. Times are on the server clock. */
sealed interface RealtimeAuth {
    data object Ok : RealtimeAuth

    data class Refreshing(val retryAt: Long, val since: Long) : RealtimeAuth

    data class Recovered(val until: Long) : RealtimeAuth

    data object Failed : RealtimeAuth
}

sealed interface CommandResult {
    /** `ok: true` and the fields of the answer. */
    data class Ok(val payload: JsonObject) : CommandResult

    /** [code]: the server's code, or [NOT_CONNECTED] or [TIMEOUT]. [payload]: the whole answer, which can hold a `state`. */
    data class Failed(val code: String, val payload: JsonObject? = null) : CommandResult

    companion object {
        const val NOT_CONNECTED = "not_connected"
        const val TIMEOUT = "timeout"
    }
}
