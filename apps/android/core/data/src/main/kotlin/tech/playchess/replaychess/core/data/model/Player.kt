package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.serializer

@Serializable
data class PlayerCard(
    val username: String,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val headline: PlayerRating? = null,
)

/** "Blitz" and 1480. */
@Serializable
data class PlayerRating(val label: String, val rating: Int)

/** `GET /api/players/search`, `GET /api/me/players/search`. */
@Serializable
data class PlayerSearch(val items: LenientList<PlayerCard> = emptyList())

@Serializable(with = ProfileAccess.Codec::class)
enum class ProfileAccess(override val key: String) : WireKey {
    Full("full"),
    Limited("limited"),
    ;

    internal object Codec : WireEnumSerializer<ProfileAccess>("ProfileAccess", entries, Limited)
}

@Serializable(with = ProfileVisibility.Codec::class)
enum class ProfileVisibility(override val key: String) : WireKey {
    Public("public"),
    Private("private"),
    ;

    internal object Codec : WireEnumSerializer<ProfileVisibility>("ProfileVisibility", entries, Private)
}

/** `GET /api/players/{username}`: the same for everyone who asks. */
@Serializable
data class PlayerProfile(
    val player: PublicPlayer,
    /** [ProfileAccess.Limited]: a private profile. */
    val access: ProfileAccess = ProfileAccess.Limited,
    val overview: ProfileOverview? = null,
    val states: ProfileStates = ProfileStates(),
)

@Serializable
data class PublicPlayer(
    val username: String,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val headline: PlayerRating? = null,
    val bio: String? = null,
    val countryCode: String? = null,
    val joinedAt: String = "",
    val visibility: ProfileVisibility = ProfileVisibility.Public,
    /** Time class to rating. */
    val ratings: Map<String, PoolRating> = emptyMap(),
    val gamesTotal: Int? = null,
    val gamesImported: Int? = null,
    val linked: LenientList<PublicAccount> = emptyList(),
    /** For a report. */
    val ref: String,
)

@Serializable
data class PoolRating(val rating: Int, val peak: Int = 0, val games: Int = 0, val provisional: Boolean = false)

@Serializable
data class PublicAccount(
    val provider: AccountProvider = AccountProvider.Unknown,
    val username: String,
    val rating: Int? = null,
)

@Serializable
data class ProfileOverview(
    val defaultPool: TimeClass = TimeClass.Unknown,
    val ratingHistory: RatingHistory? = null,
    val recentGames: LenientList<GameRow> = emptyList(),
    val strengths: ProfileStrengths? = null,
    val strengthsProgress: StrengthsProgress = StrengthsProgress(),
    val milestones: LenientList<Milestone> = emptyList(),
)

/** [href] is a web path. */
@Serializable
data class ProfileStrengths(val costsMost: String = "", val clock: String = "", val strength: String = "", val href: String = "")

@Serializable
data class StrengthsProgress(val analysed: Int = 0, val needed: Int = 20)

@Serializable
data class ProfileStates(val newUser: Boolean = false, val notLinked: Boolean = false)

/** `GET /api/players/{username}/rating-history`, `GET /api/me/rating-history`: 90 days. */
@Serializable
data class RatingHistory(
    val pool: TimeClass = TimeClass.Unknown,
    val points: LenientList<RatingPoint> = emptyList(),
    val first: Int? = null,
    val last: Int? = null,
    val peak: Int? = null,
    val peakAt: String? = null,
    val delta: Int? = null,
    /** The graph in words, for screen readers. */
    val aria: String = "",
)

/** `[time, rating]` on the wire. [epochSeconds] is in **seconds**. */
@Serializable(with = RatingPoint.Codec::class)
data class RatingPoint(val epochSeconds: Long, val rating: Int) {
    internal object Codec : RowSerializer<RatingPoint, Long>(
        Long.serializer(),
        { RatingPoint(it[0], it[1].toInt()) },
        { listOf(it.epochSeconds, it.rating.toLong()) },
    )
}

/** `GET /api/players/{username}/stats`, `GET /api/me/stats`: 90 days in one time class. */
@Serializable
data class PlayerStats(
    val pool: TimeClass = TimeClass.Unknown,
    val window: String = "90d",
    val games: Int = 0,
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    val statLine: String? = null,
    val phases: PhaseAccuracies = PhaseAccuracies(),
    val band: StatsBand? = null,
    val pendingAnalysis: Int = 0,
    val highlights: StatsHighlights = StatsHighlights(),
    val byColour: ColourScores = ColourScores(),
    /** False: too few games for the graphs. */
    val enough: Boolean = false,
)

@Serializable
data class PhaseAccuracies(
    val opening: PhaseAccuracy = PhaseAccuracy(),
    val middlegame: PhaseAccuracy = PhaseAccuracy(),
    val endgame: PhaseAccuracy = PhaseAccuracy(),
)

@Serializable
data class PhaseAccuracy(val you: Double? = null, val band: Double? = null, val analysed: Int = 0)

@Serializable
data class StatsBand(val lo: Int, val hi: Int, val label: String = "")

@Serializable
data class StatsHighlights(
    val highest: HighestRating? = null,
    val bestWin: BestWin? = null,
    val bestStreak: WinStreak? = null,
    val avgOpponent: Int? = null,
)

@Serializable
data class HighestRating(val rating: Int, val at: String = "")

@Serializable
data class BestWin(val opponent: String, val rating: Int, val gameRef: String, val title: String? = null, val at: String = "")

@Serializable
data class WinStreak(val n: Int, val from: String = "", val to: String = "")

@Serializable
data class ColourScores(val whiteScorePct: Int? = null, val blackScorePct: Int? = null)

/** `GET /api/players/{username}/milestones`, `GET /api/me/milestones`. */
@Serializable
data class Milestones(val achieved: LenientList<Milestone> = emptyList(), val next: LenientList<Milestone> = emptyList())

/** [href] is a web path. */
@Serializable
data class Milestone(
    val kind: String,
    val key: String,
    val title: String,
    val detail: String? = null,
    val fen: String? = null,
    val href: String? = null,
    val progress: Int = 0,
    val target: Int = 0,
    /** Null: not reached yet. */
    val achievedAt: String? = null,
) {
    /** For the keys of a list: most kinds have an empty [key]. */
    val id: String get() = "$kind:$key"
}

@Serializable(with = PlayerRelation.Codec::class)
enum class PlayerRelation(override val key: String) : WireKey {
    Self("self"),
    Member("member"),
    NonMember("non_member"),
    ;

    internal object Codec : WireEnumSerializer<PlayerRelation>("PlayerRelation", entries, NonMember)
}

/** `GET /api/players/{username}/me`: what this member may do with that player. */
@Serializable
data class PlayerViewer(
    val relation: PlayerRelation = PlayerRelation.NonMember,
    val access: ProfileAccess = ProfileAccess.Limited,
    val canChallenge: Boolean = false,
    val blocked: Boolean = false,
    /** For the socket: watch if the player is online. */
    val presenceTicket: String? = null,
    val h2h: HeadToHead? = null,
)

@Serializable
data class HeadToHead(
    @SerialName("w") val wins: Int = 0,
    @SerialName("d") val draws: Int = 0,
    @SerialName("l") val losses: Int = 0,
    val recent: LenientList<HeadToHeadGame> = emptyList(),
    val last: HeadToHeadLast? = null,
)

@Serializable
data class HeadToHeadGame(val gameRef: String, val playedAt: String = "")

/** [href] is a web path. */
@Serializable
data class HeadToHeadLast(val gameRef: String, val summary: String = "", val playedAt: String = "", val href: String = "")

// Blocks

@Serializable
data class BlockRequest(val username: String)

@Serializable
data class BlockAnswer(val username: String, val blockedAt: String = "")

/** A row of `GET /api/me/blocks`. [username] null: the account is gone. */
@Serializable
data class BlockedPlayer(
    val username: String? = null,
    val displayName: String = "",
    val avatarUrl: String? = null,
    val initials: String = "",
    val blockedAt: String = "",
)
