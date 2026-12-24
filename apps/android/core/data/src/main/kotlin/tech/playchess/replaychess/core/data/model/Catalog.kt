package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.serializer
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = EraKey.Codec::class)
enum class EraKey(override val key: String) : WireKey {
    Romantic("romantic"),
    Classical("classical"),
    Soviet("soviet"),
    Modern("modern"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<EraKey>("EraKey", entries, Unknown)
}

@Serializable
data class Portrait(val url96: String, val url256: String, val credit: String = "")

@Serializable
data class LegendCard(
    val slug: String,
    val ref: String,
    val name: String,
    val initials: String = "",
    val years: String = "",
    /** A living person: never call the bot by this name. */
    val living: Boolean = false,
    val eraKey: EraKey? = null,
    val style: String? = null,
    val portrait: Portrait? = null,
    val positionsCount: Int = 0,
    val lessonsCount: Int = 0,
    /** The position "Play" starts with. */
    val playSlug: String? = null,
)

/** `GET /api/catalog/legends/{slug}`. */
@Serializable
data class LegendDetail(
    val card: LegendCard,
    /** The name for buttons: "Morphy". */
    val short: String = "",
    val birthPlace: String? = null,
    val bio: String? = null,
    val themes: List<String> = emptyList(),
    val lessons: LenientList<LegendLesson> = emptyList(),
    val positions: LenientList<LegendPosition> = emptyList(),
    val articles: LenientList<CatalogArticle> = emptyList(),
)

@Serializable
data class LegendLesson(val slug: String, val title: String, val sub: String = "", val fen: String, val orient: Side = Side.WHITE)

@Serializable
data class LegendPosition(val position: PositionCard, val title: String)

@Serializable
data class CatalogArticle(val slug: String, val title: String)

/** `GET /api/catalog/lessons`. [path]: the learning path, in order. */
@Serializable
data class LessonsData(val path: LenientList<LessonBrief> = emptyList(), val lessons: LenientList<LessonBrief> = emptyList())

@Serializable
data class LessonBrief(
    val slug: String,
    val title: String,
    val idea: String = "",
    val legendSlug: String,
    val legendName: String = "",
    val legendShort: String = "",
    val year: Int = 0,
    val initials: String = "",
    val minutes: Int = 1,
)

/** The card of a lesson inside training and the Mistake Bank. [href] is a web path. */
@Serializable
data class LessonCard(val slug: String, val title: String, val minutes: Int = 1, val href: String = "")

@Serializable
data class OpeningCard(
    val slug: String,
    val eco: String = "",
    val name: String,
    val line: String = "",
    /** The pieces field of a FEN. */
    val placement: String,
    val sideToMove: Side = Side.WHITE,
)

@Serializable
data class OpeningDetail(
    val slug: String,
    val ref: String,
    val eco: String = "",
    val name: String,
    val family: String = "",
    val line: String = "",
    val fen: String,
    val plies: OpeningPlies = OpeningPlies(),
    /** One per ply; null: nothing to say about that move. */
    val ideas: List<String?> = emptyList(),
    val userColor: Side = Side.WHITE,
    val explanationUrl: String? = null,
    val legends: LenientList<OpeningLegend> = emptyList(),
    val prose: List<String> = emptyList(),
)

/** Three lists of one length: the move, and the position after it. */
@Serializable
data class OpeningPlies(val san: List<String> = emptyList(), val uci: List<String> = emptyList(), val fens: List<String> = emptyList())

@Serializable
data class OpeningLegend(val slug: String, val label: String, val initials: String = "")

/** `GET /api/openings/index`: one letter of the ECO codes. */
@Serializable
data class OpeningIndex(val rows: LenientList<OpeningIndexRow> = emptyList())

/** Four texts in a list on the wire. */
@Serializable(with = OpeningIndexRow.Codec::class)
data class OpeningIndexRow(val slug: String, val eco: String, val name: String, val ref: String) {
    internal object Codec : RowSerializer<OpeningIndexRow, String>(
        String.serializer(),
        { OpeningIndexRow(it[0], it[1], it[2], it[3]) },
        { listOf(it.slug, it.eco, it.name, it.ref) },
    )
}

@Serializable
data class PositionCard(
    val slug: String,
    val title: String,
    val white: String = "",
    val black: String = "",
    val event: String? = null,
    val year: Int? = null,
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    /** The legend's side: the one a member plays. */
    val heroSide: Side = Side.WHITE,
    val themes: List<String> = emptyList(),
    val blurb: String? = null,
    val tc: ClockSeconds,
    val label: String = "",
    val availableFrom: String? = null,
)

/** `GET /api/positions/{slug}`. It never holds the legend's move. */
@Serializable
data class PositionDetail(
    val slug: String,
    val title: String? = null,
    val white: String = "",
    val black: String = "",
    val event: String? = null,
    val year: Int? = null,
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    val heroSide: Side = Side.WHITE,
    val themes: List<String> = emptyList(),
    val blurb: String? = null,
    val tc: ClockSeconds,
    val label: String = "",
    val availableFrom: String? = null,
    val round: String? = null,
    val ecoCode: String? = null,
    val openingName: String? = null,
    val legendRefs: PositionLegends = PositionLegends(),
    /** The moves before the position, in SAN, separated by spaces. */
    val prefixSans: String = "",
    val startPly: Int = 0,
    val hasExplanation: Boolean = false,
    val articles: LenientList<CatalogArticle> = emptyList(),
)

@Serializable
data class PositionLegends(val white: PositionLegend? = null, val black: PositionLegend? = null)

@Serializable
data class PositionLegend(val slug: String, val name: String, val living: Boolean = false)

/** `meta` of `GET /api/positions`. */
@Serializable
data class PositionsMeta(
    val nextCursor: String? = null,
    val themes: LenientList<ThemeCount> = emptyList(),
    /** What to try when a search finds nothing. */
    val hint: String? = null,
)

@Serializable
data class ThemeCount(val key: String, val count: Int = 0)
