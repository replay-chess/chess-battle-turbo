package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.GamePhase

@Serializable(with = WeaknessStatus.Codec::class)
enum class WeaknessStatus(override val key: String) : WireKey {
    Insufficient("insufficient"),
    Computing("computing"),
    Ready("ready"),
    Failed("failed"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<WeaknessStatus>("WeaknessStatus", entries, Unknown)
}

/** The time classes of this feature are upper case on the wire. */
@Serializable(with = WeaknessTimeClass.Codec::class)
enum class WeaknessTimeClass(override val key: String) : WireKey {
    Bullet("BULLET"),
    Blitz("BLITZ"),
    Rapid("RAPID"),
    Classical("CLASSICAL"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<WeaknessTimeClass>("WeaknessTimeClass", entries, Unknown)
}

@Serializable(with = WeaknessListMode.Codec::class)
enum class WeaknessListMode(override val key: String) : WireKey {
    VsBand("vs_band"),
    OwnOnly("own_only"),
    MostFrequent("most_frequent"),
    ;

    internal object Codec : WireEnumSerializer<WeaknessListMode>("WeaknessListMode", entries, MostFrequent)
}

/** `GET /api/train/weakness`. */
@Serializable
data class Weakness(
    val v: Int = 1,
    val status: WeaknessStatus = WeaknessStatus.Unknown,
    val scope: WeaknessScope = WeaknessScope(),
    val scopeLabel: String = "",
    val scopeLabelShort: String = "",
    val games: WeaknessGames = WeaknessGames(),
    val progress: WeaknessProgress? = null,
    val updating: WeaknessUpdating? = null,
    /** The players we compare with. */
    val band: WeaknessBand? = null,
    val rating: Int? = null,
    val headline: WeaknessHeadline? = null,
    val listMode: WeaknessListMode = WeaknessListMode.MostFrequent,
    val top: LenientList<WeaknessRow> = emptyList(),
    val more: LenientList<WeaknessRow> = emptyList(),
    val preliminary: LenientList<EarlySign> = emptyList(),
    val weekPlan: LenientList<WeekPlanRow> = emptyList(),
    val breakdown: WeaknessBreakdown? = null,
    val offers: WeaknessOffers = WeaknessOffers(),
    val failure: WeaknessFailure? = null,
    val version: Int = 0,
    val seenVersion: Int = 0,
    val algoVersion: Int = 0,
    val computedAt: String? = null,
    val snapshotKey: String? = null,
)

/** [months]: 3, 6 or 12. */
@Serializable
data class WeaknessScope(
    val timeClasses: List<WeaknessTimeClass> = emptyList(),
    val since: String = "",
    val months: Int = 6,
    val maxGames: Int = 300,
)

@Serializable
data class WeaknessGames(
    val analysed: Int = 0,
    val inScope: Int = 0,
    val pending: Int = 0,
    val required: Int = 20,
    val preliminaryFrom: Int = 5,
)

@Serializable
data class WeaknessProgress(
    val pct: Int = 0,
    val etaSec: Int? = null,
    val stalled: Boolean = false,
    val orphaned: Boolean = false,
    val analysed: Int = 0,
    val target: Int = 1,
    val steps: LenientList<WeaknessStep> = emptyList(),
)

@Serializable(with = WeaknessStepKey.Codec::class)
enum class WeaknessStepKey(override val key: String) : WireKey {
    Import("import"),
    Grade("grade"),
    Patterns("patterns"),
    Compare("compare"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<WeaknessStepKey>("WeaknessStepKey", entries, Unknown)
}

@Serializable(with = WeaknessStepState.Codec::class)
enum class WeaknessStepState(override val key: String) : WireKey {
    Done("done"),
    Run("run"),
    Wait("wait"),
    ;

    internal object Codec : WireEnumSerializer<WeaknessStepState>("WeaknessStepState", entries, Wait)
}

@Serializable
data class WeaknessStep(
    val key: WeaknessStepKey = WeaknessStepKey.Unknown,
    val label: String,
    val pct: Int = 0,
    val state: WeaknessStepState = WeaknessStepState.Wait,
)

@Serializable
data class WeaknessUpdating(val newGames: Int = 0)

/** [source]: `lichess`, `chesscom`, `replay` or `onboarding`. */
@Serializable
data class WeaknessBand(val min: Int, val max: Int, val label: String = "", val source: String = "")

@Serializable
data class WeaknessHeadline(val text: String, val short: String = "", val verified: Boolean = true)

@Serializable(with = WeaknessTrend.Codec::class)
enum class WeaknessTrend(override val key: String) : WireKey {
    Worse("worse"),
    Same("same"),
    Better("better"),
    NotKnown("unknown"),
    ;

    internal object Codec : WireEnumSerializer<WeaknessTrend>("WeaknessTrend", entries, NotKnown)
}

@Serializable
data class WeaknessRow(
    val rank: Int,
    val pattern: String,
    val slug: String,
    val label: String,
    val noun: String? = null,
    /** `per100`, or `per100_under1min`: per 100 moves with less than a minute left. */
    val unit: String = "per100",
    val you: Double = 0.0,
    val band: Double? = null,
    val trend: WeaknessTrend = WeaknessTrend.NotKnown,
    val trendLabel: String = "",
    val events: Int = 0,
    val where: String = "",
    val example: WeaknessExample? = null,
    val inBank: Int = 0,
    /** There are puzzles for it. */
    val matchable: Boolean = false,
    val lesson: WeaknessLesson? = null,
)

@Serializable
data class WeaknessExample(val fen: String, val orient: Side = Side.WHITE, val mistakeRef: String = "")

@Serializable
data class WeaknessLesson(val slug: String, val title: String, val sub: String = "")

/** Seen in a few games, before there are enough for a profile. */
@Serializable
data class EarlySign(val pattern: String, val label: String, val seenIn: Int = 0, val of: Int = 0)

@Serializable(with = WeekPlanKind.Codec::class)
enum class WeekPlanKind(override val key: String) : WireKey {
    Drill("drill"),
    Puzzles("puzzles"),
    Lesson("lesson"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<WeekPlanKind>("WeekPlanKind", entries, Unknown)
}

/** [href] is a web path. */
@Serializable
data class WeekPlanRow(val kind: WeekPlanKind = WeekPlanKind.Unknown, val label: String, val sub: String = "", val href: String)

@Serializable
data class WeaknessBreakdown(
    val phase: PhaseBreakdown = PhaseBreakdown(),
    val clock: ClockBreakdown? = null,
    val openings: LenientList<OpeningScore> = emptyList(),
    val strengths: List<String> = emptyList(),
)

@Serializable
data class PhaseBreakdown(val sentence: String = "", val rows: LenientList<PhaseScore> = emptyList())

@Serializable
data class PhaseScore(
    @Serializable(with = GamePhaseCodec::class) val phase: GamePhase,
    val label: String = "",
    val you: Int? = null,
    val band: Int? = null,
)

@Serializable
data class ClockBreakdown(val sentence: String = "", val ariaLabel: String = "", val buckets: LenientList<ClockBucket> = emptyList())

/** [key]: `gt5`, `2to5`, `1to2` or `lt1` minutes left. */
@Serializable
data class ClockBucket(val key: String, val label: String, val per100: Double? = null, val moves: Int = 0)

@Serializable
data class OpeningScore(
    val family: String,
    val ecoRange: String = "",
    val games: Int = 0,
    val scorePct: Int = 0,
    val note: OpeningNote? = null,
)

@Serializable(with = OpeningNote.Codec::class)
enum class OpeningNote(override val key: String) : WireKey {
    MostPlayed("most_played"),
    MostPointsLost("most_points_lost"),
    BestScore("best_score"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<OpeningNote>("OpeningNote", entries, Unknown)
}

@Serializable
data class WeaknessOffers(val includeBullet: BulletOffer? = null)

@Serializable
data class BulletOffer(val bulletGames: Int = 0)

@Serializable
data class WeaknessFailure(val code: String, val retryable: Boolean = false)

/** Body of `POST /api/train/weakness/recompute`; without values the scope stays. [months]: 3, 6 or 12. */
@Serializable
data class RecomputeRequest(val timeClasses: List<WeaknessTimeClass>? = null, val months: Int? = null)

@Serializable
data class RecomputeAnswer(val status: String = "computing", val queuedAt: String = "", val scopeChanged: Boolean = false)

@Serializable
data class SeenRequest(val version: Int)
