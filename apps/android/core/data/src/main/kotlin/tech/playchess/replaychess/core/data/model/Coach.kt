@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = CoachScope.Codec::class)
enum class CoachScope(override val key: String) : WireKey {
    Game("game"),
    General("general"),
    ;

    internal object Codec : WireEnumSerializer<CoachScope>("CoachScope", entries, Game)
}

@Serializable(with = CoachKind.Codec::class)
enum class CoachKind(override val key: String) : WireKey {
    Chip("chip"),
    Typed("typed"),
    WhatIf("whatif"),
    Explain("explain"),
    ;

    internal object Codec : WireEnumSerializer<CoachKind>("CoachKind", entries, Typed)
}

@Serializable(with = CoachRole.Codec::class)
enum class CoachRole(override val key: String) : WireKey {
    User("user"),
    Coach("coach"),
    ;

    internal object Codec : WireEnumSerializer<CoachRole>("CoachRole", entries, Coach)
}

@Serializable(with = CoachMessageStatus.Codec::class)
enum class CoachMessageStatus(override val key: String) : WireKey {
    Streaming("streaming"),
    Complete("complete"),
    Fallback("fallback"),
    Failed("failed"),
    Aborted("aborted"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<CoachMessageStatus>("CoachMessageStatus", entries, Unknown)
}

@Serializable(with = CoachRating.Codec::class)
enum class CoachRating(override val key: String) : WireKey {
    Up("up"),
    Down("down"),
    ;

    internal object Codec : WireEnumSerializer<CoachRating>("CoachRating", entries, Up)
}

/** `GET /api/coach/context`. */
@Serializable
data class CoachContext(
    val scope: CoachScope = CoachScope.Game,
    val thread: CoachThread? = null,
    val messages: LenientList<CoachMessage> = emptyList(),
    /** Cursor for older messages. */
    val nextCursor: String? = null,
    val game: CoachGame? = null,
    /** In the general thread: the game the suggestions talk about. */
    val latestGame: CoachLatestGame? = null,
    val analysis: CoachAnalysis = CoachAnalysis(),
    val quota: CoachQuota,
    val limits: CoachLimits = CoachLimits(),
    val plyView: PlyView? = null,
)

@Serializable
data class CoachThread(val ref: String, val title: String = "")

@Serializable
data class CoachGame(
    val ref: String,
    val opponentName: String = "",
    val userName: String? = null,
    val userRating: Int? = null,
    val opponentRating: Int? = null,
    val userRatingLabel: String? = null,
    val opponentRatingLabel: String? = null,
    val userColor: Side = Side.WHITE,
    val result: String = "",
    val openingName: String? = null,
)

@Serializable
data class CoachLatestGame(
    val opponentName: String = "",
    val userName: String? = null,
    val userRating: Int? = null,
    val opponentRating: Int? = null,
    val userRatingLabel: String? = null,
    val opponentRatingLabel: String? = null,
    val userColor: Side = Side.WHITE,
)

@Serializable
data class CoachAnalysis(val status: AnalysisStatus = AnalysisStatus.None, val gradedPlies: Int = 0, val totalPlies: Int = 0)

@Serializable
data class CoachLimits(val questionMaxChars: Int = 500)

/** Read every number from here, none is fixed in the app. */
@Serializable
data class CoachQuota(
    val state: QuotaState = QuotaState.Ok,
    val scope: QuotaScope? = null,
    /** `month` or `trial`. */
    val period: String = "month",
    val remainingToday: Int = 0,
    val remainingPeriod: Int = 0,
    val resetsAt: String,
    val label: String = "",
)

@Serializable(with = QuotaState.Codec::class)
enum class QuotaState(override val key: String) : WireKey {
    Ok("ok"),
    Low("low"),
    Reached("reached"),
    Ended("ended"),
    ;

    internal object Codec : WireEnumSerializer<QuotaState>("QuotaState", entries, Ok)
}

@Serializable(with = QuotaScope.Codec::class)
enum class QuotaScope(override val key: String) : WireKey {
    Day("day"),
    Month("month"),
    Trial("trial"),
    Cost("cost"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<QuotaScope>("QuotaScope", entries, Unknown)
}

/** What the coach shows about one position of the game. */
@Serializable
data class PlyView(
    val ply: Int,
    val position: PlyPosition,
    val explain: PlyExplain? = null,
    val starter: CoachStarter? = null,
    val suggestions: LenientList<CoachSuggestion> = emptyList(),
    val engineLine: CoachLine? = null,
)

@Serializable
data class PlyPosition(
    val fen: String,
    val sideToMove: Side = Side.WHITE,
    val orient: Side = Side.WHITE,
    val lastMove: PlyMove? = null,
    val label: String = "",
)

@Serializable
data class PlyMove(val from: String, val to: String, val san: String = "")

/** The offer to explain a move. [cached]: the answer is ready and costs nothing. */
@Serializable
data class PlyExplain(
    val ply: Int,
    val san: String,
    val judgement: Judgement = Judgement.Unknown,
    val label: String = "",
    val question: String,
    val cached: Boolean = false,
)

@Serializable
data class CoachStarter(val sentences: List<String> = emptyList())

@Serializable
data class CoachSuggestion(val key: String, val label: String)

@Serializable
data class CoachSuggestions(val suggestions: LenientList<CoachSuggestion> = emptyList())

@Serializable
data class CoachLine(
    val fen: String,
    val moveNo: Int = 1,
    val sideToMove: Side = Side.WHITE,
    val san: List<String> = emptyList(),
    val uci: List<String> = emptyList(),
    val evalText: String = "",
)

@Serializable
data class CoachMessage(
    val ref: String,
    val role: CoachRole = CoachRole.Coach,
    val kind: CoachKind = CoachKind.Typed,
    val status: CoachMessageStatus = CoachMessageStatus.Unknown,
    val ply: Int? = null,
    /** The question of the member. An answer is in [sentences] or [fallback]. */
    val text: String? = null,
    val sentences: List<CoachSentence> = emptyList(),
    val verified: Boolean = false,
    val fallback: CoachFallback? = null,
    val annotations: CoachAnnotation? = null,
    val rating: CoachRating? = null,
    val createdAt: String = "",
    /** The answer can be written again. A server that says nothing means yes. */
    val retryable: Boolean = true,
)

/** [v]: every move and claim in [t] was checked; [c]: the moves that were. */
@Serializable
data class CoachSentence(val t: String, val v: Boolean = false, val c: List<CoachCheck> = emptyList())

/** [source]: `game`, `engine`, `tool` or `whatif`. */
@Serializable
data class CoachCheck(val san: String, val source: String = "")

/** The plain engine text that stands in for an answer. */
@Serializable
data class CoachFallback(val reason: FallbackReason = FallbackReason.Unknown, val text: String, val engineLine: CoachLine? = null)

@Serializable(with = FallbackReason.Codec::class)
enum class FallbackReason(override val key: String) : WireKey {
    Unverified("unverified"),
    Timeout("timeout"),
    Upstream("upstream"),
    Refusal("refusal"),
    EngineUnavailable("engine_unavailable"),
    Paused("paused"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<FallbackReason>("FallbackReason", entries, Unknown)
}

@Serializable
data class CoachAnnotation(
    val arrows: LenientList<CoachArrow> = emptyList(),
    val squares: List<String> = emptyList(),
    val line: AnnotatedLine? = null,
    /** Only in the stream: the sentence this belongs to. */
    val i: Int? = null,
)

@Serializable
data class CoachArrow(val from: String, val to: String, val tone: ArrowTone = ArrowTone.Neutral)

@Serializable(with = ArrowTone.Codec::class)
enum class ArrowTone(override val key: String) : WireKey {
    BestLine("pv-1"),
    SecondLine("pv-2"),
    Neutral("neutral"),
    Bad("bad"),
    ;

    internal object Codec : WireEnumSerializer<ArrowTone>("ArrowTone", entries, Neutral)
}

@Serializable
data class AnnotatedLine(val fen: String, val san: List<String> = emptyList(), val uci: List<String> = emptyList())

@Serializable
data class CoachMessages(val items: LenientList<CoachMessage> = emptyList(), val nextCursor: String? = null)

/** Body of `POST /api/coach/messages`. Make [clientId] once per question and send the same one again after a lost answer. */
@Serializable
data class CoachQuestion(
    val clientId: String,
    val scope: CoachScope = CoachScope.Game,
    val threadRef: String? = null,
    val gameRef: String? = null,
    val ply: Int? = null,
    val kind: CoachKind,
    val chipKey: String? = null,
    val question: String,
    /** The move to think about, with [CoachKind.WhatIf]. */
    val whatIfUci: String? = null,
)

/** Body of `POST /api/coach/hint`. [level] 1 is a nudge, 2 shows the squares. */
@Serializable
data class HintQuestion(val fen: String, val level: Int, val bestUci: String, val pv: List<String>)

@Serializable
data class CoachHint(val text: String, val verified: Boolean = false, val highlight: List<String> = emptyList())

@Serializable(with = FeedbackReason.Codec::class)
enum class FeedbackReason(override val key: String) : WireKey {
    WrongMove("wrong_move"),
    WrongEval("wrong_eval"),
    Unclear("unclear"),
    Other("other"),
    ;

    internal object Codec : WireEnumSerializer<FeedbackReason>("FeedbackReason", entries, Other)
}

/** Body of `POST /api/coach/messages/{ref}/feedback`. */
@Serializable
data class CoachFeedback(val rating: CoachRating, val reason: FeedbackReason? = null, val note: String? = null)

// The frames of the answer stream.

/** Always first. */
@Serializable
data class CoachMeta(
    val threadRef: String,
    val userMessageRef: String,
    val coachMessageRef: String,
    /** `llm`, `stored` or `template`. */
    val model: String = "llm",
    val replay: Boolean = false,
)

@Serializable
data class CoachWork(val phase: CoachPhase = CoachPhase.Unknown, val label: String? = null)

@Serializable(with = CoachPhase.Codec::class)
enum class CoachPhase(override val key: String) : WireKey {
    Thinking("thinking"),
    Engine("engine"),
    Writing("writing"),
    Rechecking("rechecking"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<CoachPhase>("CoachPhase", entries, Unknown)
}

@Serializable
data class StreamedSentence(
    val i: Int,
    val text: String,
    @EncodeDefault val verified: Boolean = true,
    val checks: List<CoachCheck> = emptyList(),
)

/** Remove the sentences from [fromIndex] on; the numbers go on from there. */
@Serializable
data class CoachRetraction(val fromIndex: Int, val reason: String = "unverified")

/** [counted]: the answer used up one question. */
@Serializable
data class CoachDone(
    val verified: Boolean = false,
    val counted: Boolean = false,
    val truncated: Boolean = false,
    val stopped: Boolean = false,
)

/** [code]: `upstream_error`, `upstream_timeout` or `internal`. */
@Serializable
data class CoachFailure(val code: String = "internal", val retryable: Boolean = false)
