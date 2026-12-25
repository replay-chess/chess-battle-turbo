package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = ComparisonStatus.Codec::class)
enum class ComparisonStatus(override val key: String) : WireKey {
    FactsReady("facts_ready"),
    Narrating("narrating"),
    Ready("ready"),
    Failed("failed"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ComparisonStatus>("ComparisonStatus", entries, Unknown)
}

@Serializable(with = LegendResult.Codec::class)
enum class LegendResult(override val key: String) : WireKey {
    WhiteWon("white_won"),
    BlackWon("black_won"),
    Draw("draw"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<LegendResult>("LegendResult", entries, Unknown)
}

@Serializable(with = DivergedBy.Codec::class)
enum class DivergedBy(override val key: String) : WireKey {
    User("user"),
    Opponent("opponent"),
    ;

    internal object Codec : WireEnumSerializer<DivergedBy>("DivergedBy", entries, User)
}

@Serializable(with = RowMark.Codec::class)
enum class RowMark(override val key: String) : WireKey {
    Match("match"),
    Split("split"),
    None("none"),
    ;

    internal object Codec : WireEnumSerializer<RowMark>("RowMark", entries, None)
}

/** The comparison with the legend in short: on the result card and in the review. */
@Serializable
data class LegendSummary(
    val status: ComparisonStatus = ComparisonStatus.Unknown,
    val legendName: String = "",
    val legendResult: LegendResult = LegendResult.Unknown,
    val matched: Int = 0,
    val compared: Int = 0,
    val divergence: SummaryDivergence? = null,
    val rows: List<SummaryRow> = emptyList(),
    val outcomeLine: String = "",
    val compareHref: String = "",
    val replayHref: String? = null,
)

@Serializable
data class SummaryDivergence(
    val ply: Int,
    val moveLabel: String = "",
    val userSan: String = "",
    val legendSan: String = "",
    val by: DivergedBy = DivergedBy.User,
)

@Serializable
data class SummaryRow(val n: String, val yours: String = "", val legend: String = "", val mark: RowMark = RowMark.None)

/** `GET /api/review/{ref}/legend`. */
@Serializable
data class LegendComparison(
    val v: Int = 1,
    val ref: String,
    val status: ComparisonStatus = ComparisonStatus.Unknown,
    val attempts: Int = 0,
    val analysisStatus: AnalysisStatus = AnalysisStatus.None,
    val legend: ComparedLegend,
    val you: Side = Side.WHITE,
    val players: Sides<ReviewPlayer>,
    val startFen: String,
    val startPly: Int = 0,
    val matched: Int = 0,
    val compared: Int = 0,
    val divergence: Divergence? = null,
    val evalAtDivergence: DivergenceEval? = null,
    val legendResult: LegendResult = LegendResult.Unknown,
    val legendTotalMoves: Int? = null,
    val userResult: GameResult = GameResult.Unknown,
    val summaryLine: String = "",
    val paragraph: String = "",
    val outcomeLine: String = "",
    val yourLine: ComparedLine = ComparedLine(),
    val legendLine: ComparedLine = ComparedLine(),
    val practice: ComparePractice,
    val hasExplanation: Boolean = false,
    /** Only when it was asked for. */
    val explanation: LegendExplanation? = null,
    val audioUrl: String? = null,
    val updatedAt: String = "",
)

@Serializable
data class ComparedLegend(
    val name: String,
    val fullName: String = "",
    val year: Int? = null,
    val title: String = "",
    val positionRef: String = "",
)

@Serializable
data class Divergence(
    val ply: Int,
    val moveLabel: String = "",
    val by: DivergedBy = DivergedBy.User,
    val userUci: String,
    val userSan: String,
    val legendUci: String,
    val legendSan: String,
    val fenBefore: String,
)

/** 0 to 100, your chance after each of the two moves. */
@Serializable
data class DivergenceEval(val userWin: Double = 50.0, val legendWin: Double = 50.0)

@Serializable
data class ComparedLine(val uci: String = "", val rows: List<ComparedRow> = emptyList())

@Serializable
data class ComparedRow(val n: String, val w: String? = null, val b: String? = null, val mark: RowMark = RowMark.None)

@Serializable
data class ComparePractice(val ply: Int = 0, val href: String, val botElo: Int = 1200)

/** The spoken lesson of a position. Times are seconds. */
@Serializable
data class LegendExplanation(
    val fen: String,
    val segments: List<ExplanationSegment> = emptyList(),
    val audioFile: String? = null,
    val alignment: WordTimes? = null,
    val generatedAt: String? = null,
)

@Serializable
data class ExplanationSegment(
    val visuals: LenientList<ExplanationVisual> = emptyList(),
    val narration: String = "",
    val startTime: Double = 0.0,
    val endTime: Double = 0.0,
)

@Serializable
data class WordTimes(
    val words: List<String> = emptyList(),
    val startTimes: List<Double> = emptyList(),
    val endTimes: List<Double> = emptyList(),
)

@Serializable(with = VisualType.Codec::class)
enum class VisualType(override val key: String) : WireKey {
    Highlight("highlight"),
    Arrow("arrow"),
    ShowMove("showMove"),
    ClearVisuals("clearVisuals"),
    ResetBoard("resetBoard"),
    UndoMoves("undoMoves"),
    AnnotateSquare("annotateSquare"),
    Annotate("annotate"),
    ShowEvalBar("showEvalBar"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<VisualType>("VisualType", entries, Unknown)
}

@Serializable
data class ExplanationVisual(
    val type: VisualType = VisualType.Unknown,
    val squares: List<String> = emptyList(),
    val color: String? = null,
    val from: String? = null,
    val to: String? = null,
    val san: String? = null,
    val count: Double? = null,
    val square: String? = null,
    val symbol: String? = null,
    val icon: String? = null,
    val score: Double? = null,
    val description: String? = null,
    val triggerTime: Double? = null,
)

@Serializable
data class ComputeAnswer(val status: String = "computing")
