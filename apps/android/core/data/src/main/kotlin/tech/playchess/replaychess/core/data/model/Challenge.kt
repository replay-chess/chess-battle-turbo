package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice

@Serializable(with = ChallengeStatus.Codec::class)
enum class ChallengeStatus(override val key: String) : WireKey {
    Open("open"),
    Accepted("accepted"),
    Expired("expired"),
    Cancelled("cancelled"),
    Declined("declined"),
    Unavailable("unavailable"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ChallengeStatus>("ChallengeStatus", entries, Unknown)
}

@Serializable(with = ChallengeStart.Codec::class)
enum class ChallengeStart(override val key: String) : WireKey {
    Start("start"),
    Legend("legend"),
    Shared("shared"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ChallengeStart>("ChallengeStart", entries, Unknown)
}

/** `GET /api/challenges/{code}`: an invitation as anyone who has the link sees it. */
@Serializable
data class Challenge(
    val code: String,
    val status: ChallengeStatus = ChallengeStatus.Unknown,
    val creator: ChallengePlayer,
    val tc: ChallengeClock,
    val rated: Boolean = false,
    /** What the creator plays; the other player gets the opposite. */
    @Serializable(with = ColorChoiceCodec::class)
    val creatorColor: ColorChoice = ColorChoice.Random,
    val startFrom: ChallengeStart = ChallengeStart.Unknown,
    val position: ChallengePosition? = null,
    val studySeconds: Int = 0,
    val expiresAt: String,
    val createdAt: String = "",
    val gameRef: String? = null,
)

@Serializable
data class ChallengePlayer(
    val ref: String,
    val username: String? = null,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val rating: Int? = null,
    val provisional: Boolean = false,
)

@Serializable
data class ChallengeClock(
    /** Key of a [ClockPreset], see [clock]. */
    val preset: String,
    val initialSeconds: Int = 0,
    val incrementSeconds: Int = 0,
    val label: String = "",
    val long: String = "",
    val group: TimeClass = TimeClass.Unknown,
) {
    val clock: ClockPreset? get() = ClockPreset.parse(preset)
}

@Serializable
data class ChallengePosition(
    val slug: String? = null,
    val name: String = "",
    val event: String? = null,
    val year: Int? = null,
    val sideToMove: Side = Side.WHITE,
    val afterLabel: String? = null,
    val fen: String,
)

/** Body of `POST /api/challenges`. */
@Serializable
data class NewChallenge(
    val startFrom: ChallengeStart,
    /** Only with [ChallengeStart.Legend]. */
    val positionSlug: String? = null,
    /** Only with [ChallengeStart.Shared]. */
    val sharedCode: String? = null,
    val tc: String,
    @Serializable(with = ColorChoiceCodec::class)
    val color: ColorChoice = ColorChoice.Random,
    val rated: Boolean = true,
    val rematchOf: String? = null,
)

@Serializable
data class CreatedChallenge(val code: String, val url: String, val expiresAt: String, val challenge: Challenge)

@Serializable
data class AcceptedChallenge(val gameRef: String, val you: Side = Side.WHITE, val rated: Boolean = false)

/** Body of `POST /api/shared-positions`: a position of the catalogue, or a [fen], or a place in a game. */
@Serializable
data class NewSharedPosition(
    val positionSlug: String? = null,
    val fen: String? = null,
    val sourceGameRef: String? = null,
    val sourcePly: Int? = null,
    val note: String? = null,
)

@Serializable
data class CreatedLink(val code: String, val url: String)

/** `GET /api/shared-positions/{code}`: what `/s/{code}` shows. */
@Serializable
data class SharedPosition(
    val code: String,
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    val title: String? = null,
    val subtitle: String? = null,
    val themes: List<String> = emptyList(),
    val note: String? = null,
    val sharer: Sharer? = null,
    val positionSlug: String? = null,
    val defaultTc: ClockSeconds = ClockSeconds(600),
    val imageVersion: Int = 1,
    val createdAt: String = "",
)

@Serializable
data class Sharer(val displayName: String, val username: String? = null, val ref: String = "")
