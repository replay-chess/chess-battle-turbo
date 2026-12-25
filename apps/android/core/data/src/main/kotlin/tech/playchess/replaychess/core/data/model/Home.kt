package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

/** `GET /api/home`. */
@Serializable
data class HomeData(
    val serverNow: String? = null,
    val state: HomeState = HomeState.Populated,
    val greeting: Greeting = Greeting(),
    val stats: HomeStats = HomeStats(),
    val `continue`: HomeContinue? = null,
    val startHere: HomeStartHere? = null,
    val bank: HomeBank = HomeBank(),
    val week: HomeWeek = HomeWeek(),
    val recent: LenientList<HomeGame> = emptyList(),
    val import: HomeImport? = null,
    val hasLinkedAccount: Boolean = false,
)

@Serializable(with = HomeState.Codec::class)
enum class HomeState(override val key: String) : WireKey {
    Populated("populated"),
    NewUser("new_user"),
    ;

    internal object Codec : WireEnumSerializer<HomeState>("HomeState", entries, Populated)
}

@Serializable
data class Greeting(val part: DayPart = DayPart.Morning, val name: String = "")

@Serializable(with = DayPart.Codec::class)
enum class DayPart(override val key: String) : WireKey {
    Morning("morning"),
    Afternoon("afternoon"),
    Evening("evening"),
    ;

    internal object Codec : WireEnumSerializer<DayPart>("DayPart", entries, Morning)
}

@Serializable
data class HomeStats(val gamesThisWeek: Int = 0, val ratingLabel: HomeRating? = null)

@Serializable
data class HomeRating(val headline: String, val week: String? = null)

@Serializable(with = ContinueKind.Codec::class)
enum class ContinueKind(override val key: String) : WireKey {
    Moments("moments"),
    Clean("clean"),
    Analysing("analysing"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ContinueKind>("ContinueKind", entries, Unknown)
}

/** The last game with something left to look at. */
@Serializable
data class HomeContinue(
    val kind: ContinueKind = ContinueKind.Unknown,
    val gameRef: String,
    val fen: String,
    val orient: Side = Side.WHITE,
    val lastMove: SquarePair? = null,
    val opponent: String = "",
    val opponentRating: Int? = null,
    val result: GameResult = GameResult.Unknown,
    val endMove: Int = 0,
    val openingName: String? = null,
    val whenLabel: String = "",
    val keyMomentCount: Int = 0,
    val accuracy: Int? = null,
    val analysis: AnalysisProgress = AnalysisProgress(),
)

@Serializable
data class AnalysisProgress(val status: AnalysisStatus = AnalysisStatus.Unknown, val done: Int = 0, val total: Int = 0)

/** The first card of a new member. [href] is a web path. */
@Serializable
data class HomeStartHere(
    val href: String,
    val fen: String,
    val orient: Side = Side.WHITE,
    val title: String = "",
    val blurb: String = "",
    val ariaLabel: String = "",
)

@Serializable
data class HomeBank(
    val due: Int = 0,
    val total: Int = 0,
    val estMin: Int = 0,
    val topTheme: HomeTheme? = null,
    val thumbs: LenientList<BankThumb> = emptyList(),
    val nextBatch: NextBatch? = null,
)

@Serializable
data class HomeTheme(val label: String, val n: Int = 0, val source: String? = null)

@Serializable
data class BankThumb(val cardRef: String, val fen: String, val orient: Side = Side.WHITE, val label: String = "")

/** [days]: Monday to Sunday. */
@Serializable
data class HomeWeek(val days: List<Boolean> = emptyList(), val games: Int = 0, val puzzles: Int = 0, val aria: String = "")

@Serializable
data class HomeGame(
    val gameRef: String,
    val result: GameResult = GameResult.Unknown,
    val opponent: String = "",
    val opponentRating: Int? = null,
    val chip: String? = null,
    val dateLabel: String = "",
)

@Serializable
data class HomeImport(
    val provider: AccountProvider = AccountProvider.Unknown,
    val imported: Int = 0,
    val total: Int? = null,
    val etaSec: Int? = null,
)
