package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = TournamentPhase.Codec::class)
enum class TournamentPhase(override val key: String) : WireKey {
    Upcoming("upcoming"),
    Lobby("lobby"),
    Live("live"),
    Finishing("finishing"),
    Finished("finished"),
    Cancelled("cancelled"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<TournamentPhase>("TournamentPhase", entries, Unknown)
}

@Serializable(with = TournamentVisibility.Codec::class)
enum class TournamentVisibility(override val key: String) : WireKey {
    Public("public"),
    Invite("invite"),
    ;

    internal object Codec : WireEnumSerializer<TournamentVisibility>("TournamentVisibility", entries, Public)
}

@Serializable
data class TournamentCard(
    val ref: String,
    val slug: String,
    val name: String,
    val description: String = "",
    val clock: TournamentClock,
    val durationMinutes: Int = 1,
    /** The start position of the games. */
    val source: TournamentPosition,
    val positionsCount: Int = 1,
    val players: Int = 0,
    val cap: Int? = null,
    val liveGames: Int = 0,
    val phase: TournamentPhase = TournamentPhase.Unknown,
    val startsAt: String,
    val lobbyOpensAt: String = "",
    val endsAt: String? = null,
    val lateJoinUntil: String? = null,
    val finishedAt: String? = null,
    val scoring: TournamentScoring = TournamentScoring(),
    val topAvatars: LenientList<Person> = emptyList(),
    val visibility: TournamentVisibility = TournamentVisibility.Public,
)

@Serializable
data class TournamentClock(
    val initialSeconds: Int,
    val incrementSeconds: Int = 0,
    val label: String = "",
    val pool: TimeClass = TimeClass.Unknown,
)

@Serializable
data class TournamentPosition(
    val order: Int = 0,
    val label: String = "",
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    val note: String? = null,
)

/** [fire]: points count double after two wins in a row. */
@Serializable
data class TournamentScoring(val win: Int = 2, val draw: Int = 1, val fire: Boolean = false)

@Serializable
data class Person(
    val ref: String? = null,
    val username: String? = null,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val rating: Int? = null,
)

/** `GET /api/tournaments`. The counts come only with the first page. */
@Serializable
data class TournamentList(val counts: TournamentCounts? = null, val items: LenientList<TournamentCard> = emptyList())

@Serializable
data class TournamentCounts(val live: Int = 0, val upcoming: Int = 0, val finished: Int = 0)

/** `GET /api/tournaments/{slug}`. [serverNow]: epoch milliseconds. */
@Serializable
data class TournamentSnapshot(
    val tournament: TournamentDetail,
    val standingsVersion: Int = 0,
    val topBoardHint: TopBoard? = null,
    val serverNow: Long = 0,
)

/** The fields of a [TournamentCard] and more. */
@Serializable
data class TournamentDetail(
    val ref: String,
    val slug: String,
    val name: String,
    val description: String = "",
    val clock: TournamentClock,
    val durationMinutes: Int = 1,
    val source: TournamentPosition,
    val positionsCount: Int = 1,
    val players: Int = 0,
    val cap: Int? = null,
    val liveGames: Int = 0,
    val phase: TournamentPhase = TournamentPhase.Unknown,
    val startsAt: String,
    val lobbyOpensAt: String = "",
    val endsAt: String? = null,
    val lateJoinUntil: String? = null,
    val finishedAt: String? = null,
    val scoring: TournamentScoring = TournamentScoring(),
    val topAvatars: LenientList<Person> = emptyList(),
    val visibility: TournamentVisibility = TournamentVisibility.Public,
    val host: Person? = null,
    val positions: LenientList<TournamentPosition> = emptyList(),
    val startedAt: String? = null,
    val cancelledReason: String? = null,
)

/** The game of the two best players. */
@Serializable
data class TopBoard(
    val gameRef: String,
    val moveNo: Int = 0,
    val fen: String,
    val lastMove: SquarePair? = null,
    val clocks: GameClocks? = null,
    val white: TopPlayer = TopPlayer(),
    val black: TopPlayer = TopPlayer(),
    val gamesPlayed: Sides<Int> = Sides(0, 0),
)

@Serializable
data class TopPlayer(
    val ref: String? = null,
    val username: String? = null,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val rating: Int? = null,
    val rank: Int? = null,
    val score: Int = 0,
    val fire: Boolean = false,
)

/** A row of `GET /api/tournaments/{slug}/participants`. [tags]: `host`, `you`. */
@Serializable
data class Participant(val player: Person, val seed: Int = 1, val joinedAt: String = "", val tags: List<String> = emptyList())

@Serializable
data class StandingRow(
    val rank: Int,
    val prevRank: Int? = null,
    val player: Person,
    val games: Int = 0,
    val score: Int = 0,
    val w: Int = 0,
    val d: Int = 0,
    val l: Int = 0,
    val streak: Int = 0,
    val fire: Boolean = false,
)

/** `GET /api/tournaments/{slug}/standings`. The next page starts after the last rank. */
@Serializable
data class Standings(val version: Int = 0, val total: Int = 0, val rows: LenientList<StandingRow> = emptyList())

@Serializable(with = ArenaState.Codec::class)
enum class ArenaState(override val key: String) : WireKey {
    NotParticipant("not_participant"),
    Idle("idle"),
    InGame("in_game"),
    ;

    internal object Codec : WireEnumSerializer<ArenaState>("ArenaState", entries, NotParticipant)
}

/** `GET /api/tournaments/{slug}/me`. */
@Serializable
data class MyTournament(
    val participant: Boolean = false,
    val isHost: Boolean = false,
    val canLeave: Boolean = false,
    val seed: Int? = null,
    val of: Int = 0,
    val row: StandingRow? = null,
    val state: ArenaState = ArenaState.NotParticipant,
    val currentGameRef: String? = null,
    val inviteUrl: String? = null,
    val accessCode: String? = null,
    val entitled: Boolean = false,
)

@Serializable
data class JoinRequest(val inviteCode: String? = null)

/** [lobbyUrl] is a web path. */
@Serializable
data class JoinedTournament(val me: MyTournament, val lobbyUrl: String = "")

@Serializable
data class StartedTournament(
    val phase: TournamentPhase = TournamentPhase.Live,
    val startedAt: String = "",
    val endsAt: String = "",
    val lateJoinUntil: String = "",
)

@Serializable
data class EndedTournament(val endsAt: String = "")

/** `GET /api/tournaments/{slug}/results`. */
@Serializable
data class TournamentResults(
    val tournament: FinishedTournament,
    val podium: LenientList<StandingRow> = emptyList(),
    val standings: LenientList<StandingRow> = emptyList(),
)

@Serializable
data class FinishedTournament(
    val slug: String,
    val name: String,
    val finishedAt: String = "",
    val clock: TournamentClock,
    val players: Int = 0,
)

/** `GET /api/tournaments/{slug}/results/me`. */
@Serializable
data class MyResults(
    val played: Boolean = false,
    val rank: Int? = null,
    val of: Int = 0,
    val score: Int = 0,
    val games: Int = 0,
    val w: Int = 0,
    val d: Int = 0,
    val l: Int = 0,
    val ratingDelta: Int? = null,
    val bestGame: BestGame? = null,
    /** Null: the reviews are not finished. */
    val coachMoments: Int? = null,
    val pendingAnalyses: Int = 0,
    val rows: LenientList<MyResultRow> = emptyList(),
)

@Serializable
data class BestGame(val gameRef: String, val headline: String = "", val opponent: Person = Person())

@Serializable
data class MyResultRow(
    val gameRef: String,
    val result: GameResult = GameResult.Unknown,
    val opponent: Person = Person(),
    val note: String? = null,
    val points: Int = 0,
    val fire: Boolean = false,
    val playedAt: String = "",
)

@Serializable(with = InviteState.Codec::class)
enum class InviteState(override val key: String) : WireKey {
    Open("open"),
    StartingSoon("starting_soon"),
    LateEntry("late_entry"),
    Closed("closed"),
    Full("full"),
    Cancelled("cancelled"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<InviteState>("InviteState", entries, Unknown)
}

/** `GET /api/tournament-invites/{code}`. [serverNow]: epoch milliseconds. */
@Serializable
data class TournamentInvite(
    val tournament: TournamentCard,
    val format: String = "arena",
    val inviter: Person? = null,
    val joinState: InviteState = InviteState.Unknown,
    val serverNow: Long = 0,
)

/** `GET /api/me/tournaments`. */
@Serializable
data class MyTournaments(val items: LenientList<MyTournamentRow> = emptyList())

@Serializable
data class MyTournamentRow(
    val slug: String,
    val phase: TournamentPhase = TournamentPhase.Unknown,
    val rank: Int? = null,
    val score: Int = 0,
    val card: TournamentCard? = null,
)
