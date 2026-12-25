package tech.playchess.replaychess.core.chess.bot

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.math.abs
import kotlin.math.floor

/** One strength of the bot: how much it thinks, and how often it does not play its best move. */
@Serializable
data class LadderRung(
    /** The number shown: "Engine 1400". */
    val elo: Int,
    val nodes: Long,
    /** How many lines the search reports; the alternatives come from lines 2 to 4. */
    val multiPv: Int,
    /** Null: always the best move. */
    val weaken: Weakening? = null,
)

@Serializable
data class Weakening(
    /** How often it plays one of the other lines, 0 to 1. */
    val altPct: Double,
    /** Such a line must lose less than this. */
    val maxLossCp: Int,
    /** How often it plays any legal move, 0 to 1. */
    val randomPct: Double,
)

/** The strengths of the bot, measured with one version of the engine ([engine]). */
@Serializable
data class Ladder(val engine: String, val rows: List<LadderRung>) {
    /** The nearest rung; between two, the lower one. */
    fun rung(elo: Int): LadderRung = rows.minBy { abs(it.elo - elo) }

    companion object {
        const val MIN_ELO = 400
        const val MAX_ELO = 2_200

        /** The strength when nothing is known about the player. */
        const val FALLBACK_ELO = 1_200

        /** The strength of the Practice engine when the server does not name one. */
        const val PRACTICE_ELO = 1_400

        private const val RESOURCE = "/rc/ladder-native.json"
        private val FORMAT = Json { ignoreUnknownKeys = true }

        /** The ladder of the engine in the app: `packages/native-engine/ladder/ladder-native.json`. */
        val native: Ladder by lazy {
            val stream = checkNotNull(Ladder::class.java.getResourceAsStream(RESOURCE)) { "$RESOURCE is not in the app" }
            FORMAT.decodeFromString<Ladder>(stream.use { it.readBytes().decodeToString() })
        }

        /** The strength to offer a player: the rating rounded to 100, from 400 to 2200. */
        fun defaultElo(rating: Double?): Int {
            if (rating == null || !rating.isFinite()) return FALLBACK_ELO
            return (floor(rating / 100 + 0.5) * 100).coerceIn(MIN_ELO.toDouble(), MAX_ELO.toDouble()).toInt()
        }

        fun defaultElo(rating: Int?): Int = defaultElo(rating?.toDouble())
    }
}
