package tech.playchess.replaychess.core.realtime.game

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.LenientList
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.json
import javax.inject.Inject
import javax.inject.Singleton

/** A game that can be watched now. */
@Serializable
data class LiveGameCard(
    val ref: String,
    val mode: GameMode = GameMode.Online,
    val timeClass: TimeClass = TimeClass.Blitz,
    val tcLabel: String = "",
    val white: Player,
    val black: Player,
    val ply: Int = 0,
    val spectators: Int = 0,
    val startedAt: Long = 0,
) {
    @Serializable
    data class Player(val name: String, val rating: Int? = null)

    /** "move 14" */
    val moveNumber: Int get() = ply / 2 + 1
}

/** The list behind "Watch Another Game" (`10` section 7.6). */
@Singleton
class RunningGames @Inject internal constructor(private val hub: RealtimeHub, private val clock: ServerClock) {
    @Serializable
    private data class Answer(val games: LenientList<LiveGameCard> = emptyList())

    private var last: Pair<Long, List<LiveGameCard>>? = null

    /** The strongest games first, at most 20. Null: the server could not be asked. The list is up to 15 seconds old. */
    suspend fun load(): List<LiveGameCard>? {
        last?.let { (loadedAt, games) -> if (clock.deviceMillis() - loadedAt < KEEP) return games }
        val answer = hub.hold(RealtimeHold.User).use {
            withTimeoutOrNull(CONNECT_WAIT) { hub.status.first { it == RealtimeStatus.Live } }
            hub.command("live:list", json())
        }
        val games = (answer as? CommandResult.Ok)?.payload?.let(::read) ?: return null
        last = clock.deviceMillis() to games
        return games
    }

    private fun read(payload: JsonObject): List<LiveGameCard>? = payload.decode(Answer.serializer())?.games

    private companion object {
        const val KEEP = 15_000L
        const val CONNECT_WAIT = 5_000L
    }
}
