@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.EncodeDefault.Mode.NEVER
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.LegendEntry

@Serializable(with = GameMode.Codec::class)
enum class GameMode(override val key: String) : WireKey {
    Bot("BOT"),
    LegendBot("LEGEND_BOT"),
    Friend("FRIEND"),
    Online("ONLINE"),
    Tournament("TOURNAMENT"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<GameMode>("GameMode", entries, Unknown)
}

@Serializable(with = GameStatus.Codec::class)
enum class GameStatus(override val key: String) : WireKey {
    WaitingForOpponent("WAITING_FOR_OPPONENT"),
    InProgress("IN_PROGRESS"),
    Completed("COMPLETED"),
    Aborted("ABORTED"),
    Cancelled("CANCELLED"),
    Expired("EXPIRED"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<GameStatus>("GameStatus", entries, Unknown)
}

@Serializable(with = GameTurnPhase.Codec::class)
enum class GameTurnPhase(override val key: String) : WireKey {
    Waiting("waiting"),
    Study("study"),
    FirstMove("first_move"),
    Playing("playing"),
    Ended("ended"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<GameTurnPhase>("GameTurnPhase", entries, Unknown)
}

/** How a game ended. */
@Serializable(with = EndMethod.Codec::class)
enum class EndMethod(override val key: String) : WireKey {
    Checkmate("checkmate"),
    Resignation("resignation"),
    Timeout("timeout"),
    TimeoutVsInsufficient("timeout_vs_insufficient"),
    Stalemate("stalemate"),
    Threefold("threefold"),
    FiftyMove("fifty_move"),
    InsufficientMaterial("insufficient_material"),
    Agreement("agreement"),
    Abandoned("abandoned"),
    Aborted("aborted"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<EndMethod>("EndMethod", entries, Unknown)
}

/**
 * A game as the server sees it: `GET /api/games/{ref}`, `POST /api/games`, and the socket's `game:state`, which leaves out
 * [status], [watchable], [updatedAt], [rev] and [legend]. Every time is epoch milliseconds on the server clock.
 */
@Serializable
data class GameSnapshot(
    val v: Int = 2,
    val ref: String,
    val seq: Int = 0,
    val serverNow: Long = 0,
    val mode: GameMode = GameMode.Unknown,
    val rated: Boolean = false,
    val timeClass: TimeClass = TimeClass.Unknown,
    /** Null: no clock. */
    val tc: GameClock? = null,
    val header: GameHeader = GameHeader(),
    val position: GamePosition? = null,
    val startFen: String,
    /** Absolute ply of the first move: 0 is White's move 1. */
    val startPly: Int = 0,
    val prefix: GamePrefix = GamePrefix(),
    /** UCI, separated by spaces. */
    val moves: String = "",
    /** Time left after each ply. */
    val clocksMs: List<Long> = emptyList(),
    val fen: String,
    val turn: Side = Side.WHITE,
    val inCheck: Boolean = false,
    val phase: GameTurnPhase = GameTurnPhase.Unknown,
    val study: StudyPhase? = null,
    val firstMove: FirstMove? = null,
    val clocks: GameClocks = GameClocks(),
    val frozen: GameFrozen? = null,
    val players: Sides<GamePlayer>,
    val you: GameViewer = GameViewer(),
    val drawOffer: DrawOffer? = null,
    /** A side may offer a draw from this ply on. */
    val canOfferAtPly: Sides<Int> = Sides(0, 0),
    val rematch: RematchOffer? = null,
    val spectators: Int = 0,
    val result: GameEnd? = null,
    val bot: GameBot? = null,
    val rematchOf: String? = null,
    /** Rating points for a win, a draw and a loss. */
    val stakes: RatingStakes? = null,
    val tournament: GameArena? = null,
    val staleAt: Long? = null,
    /** While you watch: the side of your friend. */
    val friendSide: Side? = null,
    val status: GameStatus = GameStatus.Unknown,
    val watchable: Boolean = false,
    val updatedAt: Long = 0,
    /** The number of the last saved state of a bot game: send the next one with [rev] + 1. */
    val rev: Int = 0,
    val legend: LegendGame? = null,
)

@Serializable
data class GameClock(val initialMs: Long, val incrementMs: Long = 0, val label: String = "")

@Serializable
data class GameHeader(val left: String = "", val right: String = "")

@Serializable
data class GamePosition(
    val name: String,
    val event: String? = null,
    val year: Int? = null,
    val sideToMove: Side = Side.WHITE,
    val afterLabel: String? = null,
    val legendSide: Side? = null,
)

/** The moves that led to the start position. */
@Serializable
data class GamePrefix(val sans: String = "", val startMoveNo: Int = 1, val startsBlack: Boolean = false)

@Serializable
data class StudyPhase(val endsAt: Long, val ready: Sides<Boolean> = Sides(false, false))

@Serializable
data class FirstMove(val side: Side, val deadlineAt: Long)

/** [w] and [b]: milliseconds left at the time [at]; [run]: the side whose clock runs since then. */
@Serializable
data class GameClocks(val w: Long = 0, val b: Long = 0, val run: Side? = null, val at: Long = 0)

@Serializable
data class GameFrozen(val since: Long, val reason: String = "restart")

@Serializable
data class GamePlayer(
    val ref: String? = null,
    val displayName: String = "",
    val initials: String = "",
    val avatarUrl: String? = null,
    val rating: Int? = null,
    val isBot: Boolean = false,
    val online: Boolean = false,
    /** Gone, and may come back until this time. */
    val graceEndsAt: Long? = null,
    val ready: Boolean? = null,
    val provisional: Boolean = false,
)

@Serializable
data class GameViewer(val role: ViewerRole = ViewerRole.Spectator, val color: Side? = null)

@Serializable(with = ViewerRole.Codec::class)
enum class ViewerRole(override val key: String) : WireKey {
    Player("player"),
    Spectator("spectator"),
    ;

    internal object Codec : WireEnumSerializer<ViewerRole>("ViewerRole", entries, Spectator)
}

@Serializable
data class DrawOffer(val by: Side, val ply: Int = 0)

@Serializable
data class RematchOffer(val by: Side, val expiresAt: Long, val offersUsed: Int = 0)

/** [winner] null: a draw, or an aborted game. */
@Serializable
data class GameEnd(
    val winner: Side? = null,
    val method: EndMethod = EndMethod.Unknown,
    val ply: Int = 0,
    val endedAt: Long = 0,
    val abortedBy: String? = null,
)

@Serializable
data class GameBot(val elo: Int, val name: String = "")

@Serializable
data class RatingStakes(val win: Int = 0, val draw: Int = 0, val loss: Int = 0)

@Serializable
data class GameArena(
    val slug: String,
    val name: String = "",
    val endsAt: Long = 0,
    val arenaClosed: Boolean = false,
    val place: Int? = null,
    val of: Int = 0,
    val points: Int? = null,
    val fire: Boolean = false,
)

/** A practice game from a legend position. */
@Serializable
data class LegendGame(
    val slug: String,
    val heroName: String = "",
    val opponentName: String = "",
    val heroSide: Side = Side.WHITE,
    val heroLiving: Boolean = false,
    val legend: LegendShort? = null,
    val seriesNo: Int = 1,
    @Serializable(with = LegendEntryCodec::class)
    val entry: LegendEntry = LegendEntry.Catalogue,
    val next: NextPosition? = null,
    /** Only after the game. */
    val reveal: LegendReveal? = null,
)

@Serializable
data class LegendShort(val slug: String, val short: String = "")

@Serializable
data class NextPosition(val slug: String, val title: String = "")

@Serializable
data class LegendReveal(
    val foundLegendMove: Boolean? = null,
    val legendMoveSan: String? = null,
    val userFirstSan: String? = null,
    val legendMateMove: Int? = null,
    val teaserKey: LegendTeaser = LegendTeaser.Unknown,
    val next: NextPosition? = null,
)

@Serializable(with = LegendTeaser.Codec::class)
enum class LegendTeaser(override val key: String) : WireKey {
    Found("found"),
    Different("different"),
    OtherSide("other_side"),
    Graded("graded"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<LegendTeaser>("LegendTeaser", entries, Unknown)
}

/** `GET /api/games/{ref}`. */
@Serializable
data class GameDetail(
    val snapshot: GameSnapshot,
    val ratings: Sides<RatingChange>? = null,
    /** The two have played too many rated games together today: this one gave no points. */
    val pairCapped: Boolean = false,
    val positionSlug: String? = null,
)

@Serializable
data class RatingChange(
    val pool: TimeClass = TimeClass.Unknown,
    val before: Int = 0,
    val after: Int = 0,
    val delta: Int = 0,
    val provisional: Boolean = false,
)

/** Where a new bot game starts. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface GameStart {
    @Serializable
    @SerialName("initial")
    data object Initial : GameStart

    @Serializable
    @SerialName("random_position")
    data object RandomPosition : GameStart

    @Serializable
    @SerialName("legend")
    data class Legend(val legendRef: String) : GameStart

    @Serializable
    @SerialName("position")
    data class Position(val positionRef: String) : GameStart

    @Serializable
    @SerialName("opening")
    data class Opening(val openingRef: String) : GameStart

    @Serializable
    @SerialName("legend_position")
    data class LegendPosition(val slug: String) : GameStart

    @Serializable
    @SerialName("shared")
    data class Shared(val code: String) : GameStart
}

@Serializable(with = NewGameReason.Codec::class)
enum class NewGameReason(override val key: String) : WireKey {
    New("new"),
    Rematch("rematch"),
    Restart("restart"),
    Next("next"),
    ;

    internal object Codec : WireEnumSerializer<NewGameReason>("NewGameReason", entries, New)
}

/** Body of `POST /api/games`. [mode] is [GameMode.Bot] or [GameMode.LegendBot]. */
@Serializable
data class NewGame(
    val mode: GameMode,
    val start: GameStart,
    /** [NewGameColor.Auto]: the legend's side. */
    val color: NewGameColor = NewGameColor.Auto,
    /** 400 to 2200. */
    @EncodeDefault(NEVER)
    val botElo: Int? = null,
    /** Null: no clock. It is sent as null, because the server's default is 10 minutes. */
    val tc: ClockSeconds?,
    @EncodeDefault(NEVER)
    val parentGameRef: String? = null,
    val reason: NewGameReason = NewGameReason.New,
    @EncodeDefault(NEVER)
    @Serializable(with = LegendEntryCodec::class)
    val entry: LegendEntry? = null,
)

@Serializable(with = NewGameColor.Codec::class)
enum class NewGameColor(override val key: String) : WireKey {
    White("w"),
    Black("b"),
    Random("random"),
    Auto("auto"),
    ;

    internal object Codec : WireEnumSerializer<NewGameColor>("NewGameColor", entries, Auto)
}

fun ColorChoice.forNewGame(): NewGameColor = when (this) {
    ColorChoice.White -> NewGameColor.White
    ColorChoice.Black -> NewGameColor.Black
    ColorChoice.Random -> NewGameColor.Random
}

@Serializable
data class NewGameAnswer(val game: GameSnapshot)

@Serializable
data class Assists(val hints: Int = 0, val undos: Int = 0)

/** Body of `POST /api/games/{ref}/checkpoint`: the whole game so far. [rev] grows by one with each call. */
@Serializable
data class GameCheckpoint(val rev: Int, val moves: List<String>, val clocksMs: List<Long>, val assists: Assists = Assists())

/** Body of `POST /api/games/{ref}/complete`. The server plays the moves again and refuses a claim that does not fit. */
@Serializable
data class GameCompletion(
    val rev: Int,
    val moves: List<String>,
    val clocksMs: List<Long>,
    val result: CompletionResult,
    val method: EndMethod,
    val assists: Assists = Assists(),
    val endedAtClient: Long,
    val finalClocksMs: Sides<Long>? = null,
)

@Serializable(with = CompletionResult.Codec::class)
enum class CompletionResult(override val key: String) : WireKey {
    White("w"),
    Black("b"),
    Draw("draw"),
    Aborted("aborted"),
    ;

    internal object Codec : WireEnumSerializer<CompletionResult>("CompletionResult", entries, Aborted)
}

@Serializable
data class CompletedGame(
    val status: GameStatus = GameStatus.Unknown,
    /** `WHITE`, `BLACK`, `DRAW` or `NONE`. */
    val outcome: String = "NONE",
    val method: EndMethod = EndMethod.Unknown,
    val analysis: QueuedAnalysis = QueuedAnalysis(),
    val comparison: LegendSummary? = null,
    val legend: LegendReveal? = null,
)

@Serializable
data class QueuedAnalysis(val status: AnalysisStatus = AnalysisStatus.None, val etaSec: Int? = null)

/** A row of the archive: `GET /api/me/games`, `GET /api/players/{username}/games`. */
@Serializable
data class GameRow(
    val ref: String,
    val color: Side = Side.WHITE,
    val result: GameResult = GameResult.Unknown,
    val opponent: GameOpponent = GameOpponent(),
    val headline: String? = null,
    val opening: OpeningName? = null,
    val positionTitle: String? = null,
    val tc: GameTimeControl = GameTimeControl(),
    val playedAt: String,
    val playedAtLabel: String = "",
    val ratingDelta: Int? = null,
    val source: GameOrigin = GameOrigin.Unknown,
    val finalFen: String,
    val analysisStatus: AnalysisStatus = AnalysisStatus.None,
    val momentsCount: Int = 0,
    val accuracy: Int? = null,
    val hasComparison: Boolean = false,
)

@Serializable
data class GameOpponent(
    val name: String = "",
    val rating: Int? = null,
    val kind: PlayerKind = PlayerKind.Unknown,
    val provisional: Boolean = false,
)

@Serializable
data class GameTimeControl(val label: String = "", val timeClass: TimeClass? = null)

/** `meta` of `GET /api/me/games`. The counts come only with the first page. */
@Serializable
data class GamesMeta(
    val nextCursor: String? = null,
    val filteredTotal: Int? = null,
    val counts: GameCounts? = null,
    /** The game asked for with `sel`. */
    val selected: SelectedGame? = null,
)

@Serializable
data class GameCounts(val all: Int = 0, val replay: Int? = null, val chesscom: Int? = null, val lichess: Int? = null)

/** [inFilter] false: show the row above the list. */
@Serializable
data class SelectedGame(val row: GameRow, val inFilter: Boolean = false)
