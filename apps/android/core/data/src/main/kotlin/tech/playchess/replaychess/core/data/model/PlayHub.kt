package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

/** `GET /api/play/hub`. */
@Serializable
data class PlayHub(
    val legendPractice: Boolean = false,
    val positions: LenientList<HubPosition> = emptyList(),
    /** Slugs that may be played online with a rating. */
    val ratedSlugs: List<String> = emptyList(),
    /** The position of the day. */
    val pod: PositionOfTheDay? = null,
    val ratings: HubRatings = HubRatings(),
    val liveGame: LiveGame? = null,
    /** Epoch milliseconds: seeds the server clock. */
    val serverNow: Long = 0,
)

@Serializable
data class HubPosition(
    val slug: String,
    val fen: String,
    val heroSide: Side = Side.WHITE,
    /** Key of a `ClockPreset`. */
    val tc: String? = null,
    val name: String,
    val sub: String = "",
    val theme: String? = null,
    val whiteName: String = "",
    val blackName: String = "",
    val white: String = "",
    val black: String = "",
    val event: String? = null,
    val year: Int? = null,
    val themes: List<String> = emptyList(),
    val sideToMove: Side = Side.WHITE,
    val label: String = "",
)

@Serializable
data class PositionOfTheDay(val slug: String, val fen: String, val name: String, val sub: String = "", val label: String = "")

@Serializable
data class HubRatings(
    @SerialName("BULLET") val bullet: HubRating = HubRating(),
    @SerialName("BLITZ") val blitz: HubRating = HubRating(),
    @SerialName("RAPID") val rapid: HubRating = HubRating(),
)

/** [known] is false while the number is only the start value. */
@Serializable
data class HubRating(val rating: Int = 1200, val games: Int = 0, val known: Boolean = false)

/** The game the member still has open: only one can run at a time. */
@Serializable
data class LiveGame(
    val ref: String,
    val mode: GameMode = GameMode.Unknown,
    val status: GameStatus = GameStatus.Unknown,
    val color: Side = Side.WHITE,
    val opponentName: String? = null,
)

/** `GET /api/play/legend/{slug}/resume`: the unfinished practice game of a position, or null. */
@Serializable
data class LegendResume(val gameRef: String? = null)
