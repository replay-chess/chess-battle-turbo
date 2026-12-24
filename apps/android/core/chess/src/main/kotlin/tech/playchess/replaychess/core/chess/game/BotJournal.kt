package tech.playchess.replaychess.core.chess.game

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove

/** How often the player asked for help. The server keeps it with the game. */
@Serializable
data class Assists(val hints: Int = 0, val undos: Int = 0)

/** `result` of `complete`. */
@Serializable
enum class ClaimedResult {
    @SerialName("w")
    WHITE,

    @SerialName("b")
    BLACK,

    @SerialName("draw")
    DRAW,

    @SerialName("aborted")
    ABORTED,
    ;

    val winner: Side?
        get() = when (this) {
            WHITE -> Side.WHITE
            BLACK -> Side.BLACK
            DRAW, ABORTED -> null
        }

    companion object {
        fun of(end: GameEnd): ClaimedResult = when {
            end.method == EndMethod.ABORTED -> ABORTED
            end.winner == Side.WHITE -> WHITE
            end.winner == Side.BLACK -> BLACK
            else -> DRAW
        }
    }
}

@Serializable
data class FinalClocks(val w: Long, val b: Long)

/** The body of `POST /api/games/{ref}/complete`. */
@Serializable
data class CompleteBody(
    val rev: Int,
    val moves: List<String>,
    val clocksMs: List<Long>,
    val result: ClaimedResult,
    val method: EndMethod,
    val assists: Assists,
    val endedAtClient: Long,
    /** Both clocks as the game ended; timed games only. */
    val finalClocksMs: FinalClocks? = null,
)

/** The body of `POST /api/games/{ref}/checkpoint`. */
@Serializable
data class CheckpointBody(val rev: Int, val moves: List<String>, val clocksMs: List<Long>, val assists: Assists)

/**
 * A bot game as this phone stores it after every change, about 1 KB. [rev] goes up on undo too, so a line that became
 * shorter still counts as newer.
 */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class BotJournal(
    @EncodeDefault val v: Int = VERSION,
    val rev: Int,
    val moves: List<String>,
    val clocksMs: List<Long>,
    val startedAt: Long,
    val assists: Assists,
    val updatedAt: Long,
    /** The clock that runs: the time already spent on this turn survives the end of the process. */
    val running: Running? = null,
    /** The game is over and the server has not confirmed it. */
    val pendingComplete: CompleteBody? = null,
    /** The server has the end. The journal may go once a screen has shown the ended game from the server. */
    val completeAcked: Boolean = false,
) {
    /** [side] had [ms] left at `updatedAt`, in the position after [ply] plies. */
    @Serializable
    data class Running(val side: Side, val ply: Int, val ms: Long)

    fun encode(): String = JSON.encodeToString(serializer(), this)

    /**
     * Whether to go on from this journal and not from the server's game. At the same [rev] the journal knows more when it
     * has the running clock or the end of the game.
     */
    fun isNewerThan(serverRev: Int): Boolean =
        rev > serverRev || (rev == serverRev && (running != null || pendingComplete != null))

    private val isValid: Boolean
        get() = v == VERSION && rev >= 0 && moves.all { UciMove.parse(it) != null }

    companion object {
        private const val VERSION = 1

        // Defaults are left out: `running`, `pendingComplete` and `completeAcked` are absent unless they say something.
        private val JSON = Json {
            ignoreUnknownKeys = true
            encodeDefaults = false
        }

        /** The name under which a game's journal is stored. */
        fun key(ref: String): String = "rc:bot:$ref"

        /** Null for anything damaged: then the server's game is used. A damaged running clock alone is left out. */
        fun decode(text: String?): BotJournal? {
            if (text.isNullOrEmpty()) return null
            val fields = read { JSON.parseToJsonElement(text) } as? JsonObject ?: return null
            val running = fields["running"]?.let { read<Running>(it) }?.takeIf { it.ply >= 0 && it.ms >= 0 }
            val complete = fields["pendingComplete"]?.let { read<CompleteBody>(it) }
            val rest = JsonObject(fields - "running" - "pendingComplete")
            return read<BotJournal>(rest)?.copy(running = running, pendingComplete = complete)?.takeIf { it.isValid }
        }

        private inline fun <reified T> read(element: JsonElement): T? = read { JSON.decodeFromJsonElement<T>(element) }

        private inline fun <T> read(block: () -> T): T? = try {
            block()
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
