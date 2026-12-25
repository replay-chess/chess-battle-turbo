package tech.playchess.replaychess.core.realtime.arena

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.LenientList
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.TopBoard
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.number

/** What happens in the room of an arena (`tournament:*`). `at` and other times are server time. */
sealed interface ArenaEvent {
    @Serializable
    data class PlayerJoined(val player: Person, val count: Int, val seed: Int, val at: Long = 0) : ArenaEvent

    @Serializable
    data class PlayerLeft(val playerRef: String, val count: Int, val at: Long = 0) : ArenaEvent

    /** Load the arena and the viewer's own state again. */
    @Serializable
    data class Started(val startedAt: Long = 0, val endsAt: Long = 0, val lateJoinUntil: Long = 0) : ArenaEvent

    /** Load the arena again. [delayed]: too few players, so it starts later, at [startsAt]. */
    @Serializable
    data class Updated(val fields: LenientList<String> = emptyList(), val startsAt: Long? = null, val delayed: Boolean = false) : ArenaEvent

    /** Apply it with `Standings?.after` and `MyTournament.after`. */
    @Serializable
    data class StandingsDelta(val version: Int, val of: Int, val rows: List<StandingRow>) : ArenaEvent

    @Serializable
    data class GameStarted(val gameRef: String, val whiteRef: String = "", val blackRef: String = "", val liveCount: Int = 0) : ArenaEvent

    /** When it was the viewer's game, load the viewer's own state again. */
    @Serializable
    data class GameEnded(val gameRef: String, val liveCount: Int = 0) : ArenaEvent

    /** The last two minutes, or the host ended the arena early. */
    @Serializable
    data class EndingSoon(val endsAt: Long) : ArenaEvent

    /** Go to the results; two seconds later when the viewer is still in a game. */
    @Serializable
    data class Ended(val finalVersion: Int = 0) : ArenaEvent

    /** [reason]: `not_enough_players`, `admin` or `stale`. */
    @Serializable
    data class Cancelled(val reason: String = "") : ArenaEvent

    // Not from the room, but about it.

    /** After every (re)connect. When the version on the screen is another one, load the standings with `minVersion`. */
    data class Connected(val standingsVersion: Int) : ArenaEvent

    /** The server does not know this arena any more: load it again and follow its phase. */
    data object Unknown : ArenaEvent

    /** The match card has counted down: open the viewer's game. */
    data class OpenGame(val gameRef: String) : ArenaEvent

    companion object {
        /** `tournament:top_board` is not here: see [ArenaLive]. */
        private val readers: Map<String, DeserializationStrategy<ArenaEvent>> = mapOf(
            "tournament:player_joined" to PlayerJoined.serializer(),
            "tournament:player_left" to PlayerLeft.serializer(),
            "tournament:started" to Started.serializer(),
            "tournament:updated" to Updated.serializer(),
            "tournament:standings_delta" to StandingsDelta.serializer(),
            "tournament:game_started" to GameStarted.serializer(),
            "tournament:game_ended" to GameEnded.serializer(),
            "tournament:ending_soon" to EndingSoon.serializer(),
            "tournament:ended" to Ended.serializer(),
            "tournament:cancelled" to Cancelled.serializer(),
        )

        internal fun decode(name: String, payload: JsonObject): ArenaEvent? = readers[name]?.let(payload::decode)
    }
}

/** The part of an arena that only the socket knows. */
data class ArenaLive(
    /** The game of the two best players. Null and [isKnown]: no game is running. */
    val topBoard: TopBoard? = null,
    /** False until the server said something; until then show the hint of the HTTP answer. */
    val isKnown: Boolean = false,
    val liveGames: Int? = null,
    /** Reference of the player to server time: "JUST JOINED" stands there for [JUST_JOINED]. */
    val justJoined: Map<String, Long> = emptyMap(),
    /** "We moved the start". */
    val delayedTo: Long? = null,
) {
    companion object {
        const val JUST_JOINED = 6_000L
    }
}

/** `tournament:paired`, sent to every device of the member. */
@Serializable
internal data class PairedEvent(
    val slug: String,
    val gameRef: String,
    val color: Side,
    val opponent: Person,
    val positionLabel: String = "",
    val at: Long? = null,
)

internal fun topBoardOf(payload: JsonObject): TopBoard? = payload.decode(TopBoard.serializer())

internal fun liveCountOf(payload: JsonObject): Int? = payload.number("liveCount")?.toInt()

/** The answer to `tournament:watch`. */
internal class WatchAnswer(payload: JsonObject) {
    val standingsVersion: Int = payload.number("standingsVersion")?.toInt() ?: 0
    val liveCount: Int = liveCountOf(payload) ?: 0
    val topBoard: TopBoard? = payload.child("topBoard")?.let(::topBoardOf)
    val me: ArenaViewer? = payload.child("me")?.decode(ArenaViewer.serializer())
}
