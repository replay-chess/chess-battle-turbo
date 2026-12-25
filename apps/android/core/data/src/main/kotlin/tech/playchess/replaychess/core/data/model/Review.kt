package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = ReviewGameMode.Codec::class)
enum class ReviewGameMode(override val key: String) : WireKey {
    Online("online"),
    Friend("friend"),
    Bot("bot"),
    LegendBot("legend_bot"),
    Tournament("tournament"),
    Imported("imported"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ReviewGameMode>("ReviewGameMode", entries, Unknown)
}

/**
 * `GET /api/review/{ref}`. Every `ply` in it counts from the start position of this game: 0 is the first move played here.
 * The move number is `(game.startPly + ply) / 2 + 1`.
 */
@Serializable
data class Review(
    val v: Int = 1,
    val ref: String,
    val status: AnalysisStatus = AnalysisStatus.Unknown,
    val game: ReviewGame,
    val players: Sides<ReviewPlayer>,
    val you: Side = Side.WHITE,
    /** UCI, separated by spaces. */
    val moves: String = "",
    val san: String = "",
    /** Milliseconds left after each ply; may be empty. */
    val clocks: List<Long> = emptyList(),
    val analysis: ReviewAnalysis? = null,
    val review: ReviewContent? = null,
    val share: ShareLink? = null,
)

@Serializable
data class ReviewGame(
    val mode: ReviewGameMode = ReviewGameMode.Unknown,
    val source: GameOrigin = GameOrigin.Unknown,
    val startFen: String,
    val startPly: Int = 0,
    val tc: ReviewClock = ReviewClock(),
    /** `1-0`, `0-1`, `1/2-1/2` or `*`. */
    val result: String = "*",
    val endLabel: String = "",
    val playedAt: String = "",
    val playedAtLabel: String = "",
    val opening: OpeningName? = null,
    val legend: ReviewLegend? = null,
)

@Serializable
data class ReviewClock(val label: String = "", val timeClass: TimeClass? = null, val initialSec: Int = 0, val incSec: Int = 0)

@Serializable
data class ReviewLegend(val name: String, val compareHref: String = "")

@Serializable
data class ReviewPlayer(
    val name: String,
    val rating: Int? = null,
    val initials: String = "",
    val kind: PlayerKind = PlayerKind.Unknown,
    val isYou: Boolean = false,
    val provisional: Boolean = false,
)

/** What the engine found. [evals], [best] and [j] are read by `:core:chess`. */
@Serializable
data class ReviewAnalysis(
    val version: Int = 1,
    val engineLabel: String = "",
    val depthLabel: String = "",
    /** The first [gradedPlies] plies have a grade; more follow while it runs. */
    val gradedPlies: Int = 0,
    val totalPlies: Int = 0,
    /** White's view, in centipawns: `evals[i]` is the position before ply `i`; from ±29000 on it is a mate. */
    val evals: List<Int> = emptyList(),
    /** The best move at each ply, UCI, separated by spaces; "-": unknown. */
    val best: String = "",
    /** One letter per ply. */
    val j: String = "",
    val accuracy: Sides<Int?> = Sides(null, null),
    /** Opening, middlegame, endgame; -1: not reached. */
    val phaseAccuracy: Sides<List<Double>> = Sides(emptyList(), emptyList()),
    val phases: GamePhasePlies = GamePhasePlies(),
    /** How many of each grade; the place is the number of the grade. */
    val counts: Sides<List<Int>> = Sides(emptyList(), emptyList()),
    val failure: ReviewFailure? = null,
    val queue: QueuePlace? = null,
)

@Serializable
data class GamePhasePlies(val middlegamePly: Int? = null, val endgamePly: Int? = null)

@Serializable(with = AnalysisFailure.Codec::class)
enum class AnalysisFailure(override val key: String) : WireKey {
    EngineFailed("engine_failed"),
    WorkerStalled("worker_stalled"),
    Timeout("timeout"),
    Internal("internal"),
    ;

    internal object Codec : WireEnumSerializer<AnalysisFailure>("AnalysisFailure", entries, Internal)
}

@Serializable
data class ReviewFailure(
    val failedAtPly: Int = 0,
    val retryable: Boolean = false,
    val retryAt: String? = null,
    val code: AnalysisFailure = AnalysisFailure.Internal,
)

@Serializable
data class QueuePlace(val position: Int = 0, val etaSec: Int = 0)

@Serializable(with = ReviewTextStatus.Codec::class)
enum class ReviewTextStatus(override val key: String) : WireKey {
    Pending("pending"),
    Template("template"),
    Ready("ready"),
    Fallback("fallback"),
    Composed("composed"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ReviewTextStatus>("ReviewTextStatus", entries, Unknown)
}

@Serializable
data class ReviewContent(
    val textStatus: ReviewTextStatus = ReviewTextStatus.Unknown,
    val textJobQueued: Boolean = false,
    val summary: List<CheckedSentence> = emptyList(),
    val coachLine: CheckedSentence? = null,
    val phaseLine: String = "",
    val headline: String? = null,
    /** No mistakes to walk through. */
    val isClean: Boolean = false,
    val bestPly: Int? = null,
    val bestDecision: String? = null,
    /** Up to three. */
    val moments: List<KeyMoment> = emptyList(),
    val progress: ReviewProgress = ReviewProgress(),
)

/** [v]: the sentence was checked. */
@Serializable
data class CheckedSentence(val t: String, val v: Boolean = false)

@Serializable(with = MomentPlan.Codec::class)
enum class MomentPlan(override val key: String) : WireKey {
    Attack("attack"),
    Defend("defend"),
    Trade("trade"),
    Improve("improve"),
    Unsure("unsure"),
    ;

    internal object Codec : WireEnumSerializer<MomentPlan>("MomentPlan", entries, Unsure)
}

@Serializable(with = MomentResult.Codec::class)
enum class MomentResult(override val key: String) : WireKey {
    Found("found"),
    FoundRetry("found_retry"),
    Revealed("revealed"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<MomentResult>("MomentResult", entries, Unknown)
}

@Serializable
data class KeyMoment(
    val ply: Int,
    val moveLabel: String = "",
    val judgement: Judgement = Judgement.Unknown,
    val playedUci: String,
    val playedSan: String,
    val bestUci: String,
    val bestSan: String,
    /** Moves that count as found. */
    val accept: List<String> = emptyList(),
    /** The best line, UCI, separated by spaces. */
    val line: String = "",
    val lineSan: String = "",
    /** 0 to 100, for the side that moved. */
    val winBefore: Double = 0.0,
    val winAfter: Double = 0.0,
    val intent: MomentPlan = MomentPlan.Unsure,
    val ask: String = "",
    val why: List<CheckedSentence> = emptyList(),
    /** What to say about the chosen plan; keys are the ones of [MomentPlan]. */
    val plan: Map<String, String> = emptyMap(),
    val inBank: Boolean = false,
    /** Null: not in the Mistake Bank, or training is off. */
    val card: MomentCard? = null,
    val result: MomentResult? = null,
    val attempts: Int = 0,
)

@Serializable
data class MomentCard(val ref: String, val dueLabel: String = "")

@Serializable
data class ReviewProgress(val momentIndex: Int = 0, val startedAt: String? = null, val completedAt: String? = null)

/** `GET /api/review/{ref}/status`: the poll while the socket is down. */
@Serializable
data class ReviewStatus(
    val v: Int = 1,
    val analysis: ReviewAnalysisStatus = ReviewAnalysisStatus(),
    val review: ReviewSummaryStatus = ReviewSummaryStatus(),
    val comparison: LegendSummary? = null,
    val bank: ReviewBank? = null,
)

@Serializable
data class ReviewAnalysisStatus(
    val status: AnalysisStatus = AnalysisStatus.Unknown,
    val gradedPlies: Int = 0,
    val totalPlies: Int = 0,
    val failedAtPly: Int? = null,
    val retryable: Boolean = false,
    val retryAt: String? = null,
    val code: AnalysisFailure? = null,
    val etaSec: Int? = null,
)

@Serializable
data class ReviewSummaryStatus(
    val ready: Boolean = false,
    val accuracy: Int? = null,
    val momentsCount: Int = 0,
    val isClean: Boolean = false,
    val coachLine: String? = null,
    val coachLineVerified: Boolean = false,
)

/** The moments of this game that are in the Mistake Bank. */
@Serializable
data class ReviewBank(val count: Int = 0, val plies: List<Int> = emptyList())

@Serializable(with = AnalyseReason.Codec::class)
enum class AnalyseReason(override val key: String) : WireKey {
    Opened("opened"),
    Regrade("regrade"),
    ;

    internal object Codec : WireEnumSerializer<AnalyseReason>("AnalyseReason", entries, Opened)
}

@Serializable
data class AnalyseRequest(val reason: AnalyseReason = AnalyseReason.Opened)

@Serializable
data class AnalyseAnswer(val status: AnalysisStatus = AnalysisStatus.Queued, val position: Int = 0, val etaSec: Int = 0)

@Serializable
data class RetriedAnalysis(val status: AnalysisStatus = AnalysisStatus.Queued, val resumeFromPly: Int = 0, val etaSec: Int = 0)

@Serializable(with = ProgressEventType.Codec::class)
enum class ProgressEventType(override val key: String) : WireKey {
    Viewed("viewed"),
    Attempt("attempt"),
    PlanPicked("plan_picked"),
    Revealed("revealed"),
    ShowLine("show_line"),
    ;

    internal object Codec : WireEnumSerializer<ProgressEventType>("ProgressEventType", entries, Viewed)
}

/** Body of `PATCH /api/review/{ref}/progress`. */
@Serializable
data class ProgressUpdate(val momentIndex: Int, val events: List<ProgressEvent> = emptyList())

@Serializable
data class ProgressEvent(
    val type: ProgressEventType,
    val ply: Int,
    val at: String,
    val uci: String? = null,
    val correct: Boolean? = null,
    val chip: MomentPlan? = null,
)

@Serializable
data class MomentBankRequest(val inBank: Boolean)

@Serializable
data class MomentBankAnswer(val ply: Int, val inBank: Boolean = false, val card: MomentBankCard? = null)

@Serializable
data class MomentBankCard(val ref: String, val dueAt: String = "", val dueLabel: String = "")

@Serializable
data class CompletedReview(
    val accuracy: Int? = null,
    val moments: Int = 0,
    val found: Int = 0,
    val revealed: Int = 0,
    val isClean: Boolean = false,
    val bestThisMonth: Boolean = false,
    val completedAt: String = "",
)

/** `GET /api/review/{ref}/complete`. The last four fields are missing while training is off. */
@Serializable
data class ReviewComplete(
    val v: Int = 1,
    val ref: String,
    val header: ReviewCompleteHeader = ReviewCompleteHeader(),
    val accuracy: Int? = null,
    val moments: List<CompleteMoment> = emptyList(),
    val found: Int = 0,
    val reviewed: Int = 0,
    val isClean: Boolean = false,
    val bestDecision: String? = null,
    val brilliant: Int = 0,
    val standouts: List<StandoutMove> = emptyList(),
    val bestThisMonth: Boolean = false,
    val partial: Boolean = false,
    val shareEnabled: Boolean = false,
    val added: Int? = null,
    val nextDueAt: String? = null,
    val nextDueLabel: String? = null,
    val drillHref: String? = null,
)

@Serializable
data class ReviewCompleteHeader(val eyebrow: String = "", val opponentName: String = "", val resultLabel: String = "")

@Serializable
data class CompleteMoment(
    val ply: Int,
    val moveLabel: String = "",
    val fenAfter: String,
    val playedSan: String,
    val bestSan: String,
    val judgement: Judgement = Judgement.Unknown,
    val why0: String? = null,
    val result: MomentResult? = null,
    val inBank: Boolean? = null,
)

@Serializable
data class StandoutMove(
    val ply: Int,
    val moveLabel: String = "",
    val fenAfter: String,
    val san: String,
    val judgement: Judgement = Judgement.Unknown,
    val caption: String = "",
)

// Practice from a position.

@Serializable(with = PracticeSource.Codec::class)
enum class PracticeSource(override val key: String) : WireKey {
    Game("game"),
    Position("position"),
    Fen("fen"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<PracticeSource>("PracticeSource", entries, Unknown)
}

/** `GET /api/practice/context`. The `…Href` fields are web paths. */
@Serializable
data class PracticeContext(
    val source: PracticeSource = PracticeSource.Unknown,
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    val humanColor: Side = Side.WHITE,
    val title: String = "",
    val fromLabel: String? = null,
    val botElo: Int = 1200,
    val backHref: String = "",
    val compareHref: String? = null,
    val planLine: String? = null,
)

// The public link of a review.

@Serializable
data class ShareLink(
    val code: String,
    val url: String,
    val imageUrl: String = "",
    val expiresAt: String = "",
    val showUsername: Boolean = true,
)

@Serializable(with = ShareFrom.Codec::class)
enum class ShareFrom(override val key: String) : WireKey {
    ReviewMenu("review_menu"),
    Complete("complete"),
    ;

    internal object Codec : WireEnumSerializer<ShareFrom>("ShareFrom", entries, ReviewMenu)
}

@Serializable
data class ShareRequest(val showUsername: Boolean = true, val momentPly: Int? = null, val from: ShareFrom = ShareFrom.ReviewMenu)

@Serializable
data class ShareUpdate(val showUsername: Boolean)

/** `GET /api/share/{code}`: a shared review as anyone who has the link sees it. */
@Serializable
data class SharedReviewLink(
    val code: String,
    val url: String,
    val imageUrl: String = "",
    val expiresAt: String? = null,
    val review: SharedReview,
)

@Serializable
data class SharedReview(
    val v: Int = 1,
    val kind: String = "review",
    val players: Sides<SharedPlayer>,
    val result: String = "*",
    val endLabel: String = "",
    val tcLabel: String = "",
    val playedOn: String = "",
    val startFen: String,
    val moves: String = "",
    val san: String = "",
    val j: String = "",
    val evals: List<Int> = emptyList(),
    val accuracy: SharedAccuracy = SharedAccuracy(),
    val moment: SharedMoment? = null,
    val summary: List<String> = emptyList(),
    val gradingVersion: Int = 1,
)

@Serializable
data class SharedPlayer(val name: String, val rating: Int? = null, val isYou: Boolean = false, val provisional: Boolean = false)

@Serializable
data class SharedAccuracy(val you: Double? = null, val opp: Double? = null)

/** [judgement] is the number of the grade, 1 to 12. */
@Serializable
data class SharedMoment(
    val ply: Int,
    val playedSan: String,
    val bestSan: String,
    val judgement: Int,
    val caption: String = "",
    val arrow: SquarePair? = null,
)
