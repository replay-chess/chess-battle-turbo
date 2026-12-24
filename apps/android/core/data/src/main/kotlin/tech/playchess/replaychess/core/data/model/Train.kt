@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.EncodeDefault.Mode.NEVER
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankSource
import tech.playchess.replaychess.core.data.route.GamePhase
import tech.playchess.replaychess.core.data.route.SessionSource

@Serializable
data class ThemeRef(val key: String, val label: String)

/** When the next positions become due. */
@Serializable
data class NextBatch(
    val at: String,
    val atLabel: String = "",
    val count: Int = 0,
    val whenLabel: String? = null,
    val dayStartHour: Int? = null,
    val dayKey: String? = null,
    val todayKey: String? = null,
    val todayEndsAt: String? = null,
)

// Today

@Serializable(with = TodayState.Codec::class)
enum class TodayState(override val key: String) : WireKey {
    Default("default"),
    NothingDue("nothingdue"),
    ;

    internal object Codec : WireEnumSerializer<TodayState>("TodayState", entries, Default)
}

/** `GET /api/train/today`. */
@Serializable
data class TrainToday(
    val serverNow: String? = null,
    /** The training day, `YYYY-MM-DD` in the member's zone. */
    val dayKey: String,
    val weekdayLabel: String = "",
    val plannedMinutes: Int = 0,
    val state: TodayState = TodayState.Default,
    val streak: Streak = Streak(),
    val plan: TodayPlan = TodayPlan(),
    val due: DueToday = DueToday(),
    val nextBatch: NextBatch? = null,
    val allTraining: AllTraining = AllTraining(),
    val mastery: LenientList<ThemeMastery> = emptyList(),
    val keepGoing: PathLink? = null,
    val puzzleRating: PuzzleScore = PuzzleScore(),
    val prefs: TrainDayPrefs = TrainDayPrefs(),
    val lessons: LenientList<TodayLessons> = emptyList(),
    /** Null: opening lines are off. */
    val openingLines: OpeningLines? = null,
)

/** [week]: Monday to Sunday. */
@Serializable
data class Streak(val current: Int = 0, val best: Int = 0, val week: List<Boolean> = emptyList(), val aria: String = "")

@Serializable
data class TodayPlan(
    val steps: LenientList<PlanStep> = emptyList(),
    val done: Int = 0,
    val total: Int = 0,
    /** `bank`, `games20` or `new`. */
    val basis: String = "new",
    val cta: PlanCta = PlanCta(),
    val footnote: String = "",
)

@Serializable(with = PlanStepKind.Codec::class)
enum class PlanStepKind(override val key: String) : WireKey {
    Bank("bank"),
    Puzzles("puzzles"),
    Lesson("lesson"),
    Review("review"),
    Import("import"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<PlanStepKind>("PlanStepKind", entries, Unknown)
}

@Serializable(with = PlanStepStatus.Codec::class)
enum class PlanStepStatus(override val key: String) : WireKey {
    Due("due"),
    Next("next"),
    Done("done"),
    ;

    internal object Codec : WireEnumSerializer<PlanStepStatus>("PlanStepStatus", entries, Next)
}

/** [href] is a web path. */
@Serializable
data class PlanStep(
    val kind: PlanStepKind = PlanStepKind.Unknown,
    val title: String,
    val subtitle: String = "",
    val estMin: Int = 1,
    val status: PlanStepStatus = PlanStepStatus.Next,
    val href: String,
)

@Serializable(with = PlanCtaKind.Codec::class)
enum class PlanCtaKind(override val key: String) : WireKey {
    Start("start"),
    Continue("continue"),
    KeepGoing("keep_going"),
    ;

    internal object Codec : WireEnumSerializer<PlanCtaKind>("PlanCtaKind", entries, Start)
}

@Serializable
data class PlanCta(val kind: PlanCtaKind = PlanCtaKind.Start, val label: String = "", val href: String? = null)

/** [shown] is what the daily cap leaves of [raw]. */
@Serializable
data class DueToday(
    val shown: Int = 0,
    val raw: Int = 0,
    val capRemaining: Int = 0,
    val cap: Int = 0,
    val waitingLine: String? = null,
    val preview: LenientList<DuePreview> = emptyList(),
)

@Serializable
data class DuePreview(
    val cardRef: String,
    val fen: String,
    val orient: Side = Side.WHITE,
    val lastMove: SquarePair? = null,
    val themeLabel: String = "",
    val opponent: String = "",
    val moveNo: Int = 1,
    val label: String = "",
)

@Serializable
data class AllTraining(
    val bank: BankCount = BankCount(),
    val puzzles: PuzzleThemes = PuzzleThemes(),
    val weakness: WeaknessTeaser? = null,
)

@Serializable
data class BankCount(val due: Int = 0, val total: Int = 0)

@Serializable
data class PuzzleThemes(val themes: LenientList<ThemeMastery> = emptyList())

@Serializable
data class WeaknessTeaser(val label: String, val inBank: Int = 0, val href: String = "")

/** [pct] null: too few tries to say. */
@Serializable
data class ThemeMastery(val key: String, val label: String, val pct: Int? = null)

/** A button that opens a web path. */
@Serializable
data class PathLink(val href: String, val label: String)

@Serializable
data class PuzzleScore(val value: Int = 0, val provisional: Boolean = true)

@Serializable
data class TrainDayPrefs(val timeZone: String = "UTC", val dayStartHour: Int = 0, val releaseHour: Int = 0)

@Serializable
data class TodayLessons(
    val legendSlug: String,
    val legendShort: String = "",
    val done: Int = 0,
    val total: Int = 0,
    val nextSlug: String? = null,
)

@Serializable
data class OpeningLines(val due: Int = 0, val total: Int = 0, val nextDueLabel: String? = null)

// Mistake Bank

@Serializable(with = BankState.Codec::class)
enum class BankState(override val key: String) : WireKey {
    Empty("empty"),
    CaughtUp("caughtup"),
    Default("default"),
    ;

    internal object Codec : WireEnumSerializer<BankState>("BankState", entries, Default)
}

/** `GET /api/train/bank`, the first page. Later pages are [BankRows]. */
@Serializable
data class BankPage(
    val serverNow: String? = null,
    val state: BankState = BankState.Default,
    val counts: BankCounts = BankCounts(),
    val rows: LenientList<BankRow> = emptyList(),
    val facets: BankFacets = BankFacets(),
    val upcoming: LenientList<UpcomingBatch> = emptyList(),
    val nextBatch: NextBatch? = null,
    val focusTheme: ThemeRef? = null,
    val emptyCtas: BankEmpty? = null,
    val lesson: LessonCard? = null,
    val start: BankStart? = null,
)

@Serializable
data class BankRows(val rows: LenientList<BankRow> = emptyList())

@Serializable
data class BankCounts(
    val due: Int = 0,
    val dueRaw: Int = 0,
    val all: Int = 0,
    val capRemaining: Int = 0,
    val cap: Int? = null,
)

@Serializable
data class BankFacets(
    val theme: LenientList<Facet> = emptyList(),
    val phase: LenientList<Facet> = emptyList(),
    val source: LenientList<Facet> = emptyList(),
)

@Serializable
data class Facet(val key: String, val label: String, val n: Int = 0)

@Serializable
data class UpcomingBatch(val label: String, val n: Int = 0)

@Serializable
data class BankEmpty(val lastGame: BankLastGame? = null, val hasLinkedAccount: Boolean = false)

@Serializable
data class BankLastGame(val gameRef: String, val opponent: String = "", val reviewed: Boolean = false)

/** What the big button starts. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface BankStart {
    @Serializable
    @SerialName("resume")
    data class Resume(val ref: String, val remaining: Int, val total: Int) : BankStart

    @Serializable
    @SerialName("new")
    data class New(val n: Int) : BankStart

    @Serializable
    @SerialName("unknown")
    data object Unknown : BankStart
}

@Serializable
data class BankRow(
    val cardRef: String,
    val fen: String,
    val orient: Side = Side.WHITE,
    val lastMove: SquarePair? = null,
    val theme: ThemeRef,
    val judgement: Judgement = Judgement.Unknown,
    val playedSan: String = "",
    val moveNo: Int = 1,
    val opponent: String = "",
    val playedAtLabel: String = "",
    @Serializable(with = GamePhaseCodec::class)
    val phase: GamePhase = GamePhase.Middlegame,
    @Serializable(with = BankSourceCodec::class)
    val source: BankSource = BankSource.Own,
    /** 0 to 5. */
    val mastery: Int = 0,
    val isDue: Boolean = false,
    val nextLabel: String? = null,
    val skippedToday: Boolean = false,
    val occurrences: Int = 1,
    val gameRef: String,
    val gamePly: Int? = null,
)

/** `meta` of `GET /api/train/bank`. */
@Serializable
data class BankMeta(val nextCursor: String? = null, val complete: Boolean = false)

// Puzzle themes

/** `GET /api/train/themes`. */
@Serializable
data class ThemeList(val options: LenientList<ThemeOption> = emptyList(), val rating: Int = 0)

@Serializable(with = ThemeGroup.Codec::class)
enum class ThemeGroup(override val key: String) : WireKey {
    Recommended("recommended"),
    Tactics("tactics"),
    Material("material"),
    Mates("mates"),
    Defence("defence"),
    Special("special"),
    Endgames("endgames"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ThemeGroup>("ThemeGroup", entries, Unknown)
}

@Serializable
data class ThemeOption(
    val key: String,
    val label: String,
    val group: ThemeGroup = ThemeGroup.Unknown,
    val pct: Int? = null,
    val attempts: Int = 0,
    val available: Int = 0,
    val recommended: Boolean = false,
)

// Sessions

@Serializable(with = SessionKind.Codec::class)
enum class SessionKind(override val key: String) : WireKey {
    Daily("daily"),
    Bank("bank"),
    Puzzles("puzzles"),
    Weakness("weakness"),
    Practice("practice"),
    Openings("openings"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<SessionKind>("SessionKind", entries, Unknown)
}

@Serializable(with = SessionState.Codec::class)
enum class SessionState(override val key: String) : WireKey {
    Active("active"),
    Completed("completed"),
    Abandoned("abandoned"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<SessionState>("SessionState", entries, Unknown)
}

/** Body of `POST /api/train/sessions`. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface NewSession {
    @Serializable
    @SerialName("daily")
    data class Daily(@Serializable(with = SessionSourceCodec::class) val source: SessionSource = SessionSource.Plan) : NewSession

    /** [practice]: the grades change nothing. */
    @Serializable
    @SerialName("bank")
    data class Bank(
        @Serializable(with = SessionSourceCodec::class) val source: SessionSource,
        val filter: BankQueryFilter? = null,
        val cardRefs: List<String>? = null,
        val gameRef: String? = null,
        val practice: Boolean = false,
    ) : NewSession

    /** Without a [count] puzzles keep coming. */
    @Serializable
    @SerialName("puzzles")
    data class Puzzles(
        @Serializable(with = SessionSourceCodec::class) val source: SessionSource,
        val theme: String? = null,
        val count: Int? = null,
    ) : NewSession

    @Serializable
    @SerialName("practice")
    data class Practice(val fromSessionRef: String) : NewSession

    /** [size]: 10 or 20. [mix]: other themes in between. */
    @Serializable
    @SerialName("weakness")
    data class Weakness(
        @Serializable(with = SessionSourceCodec::class) val source: SessionSource = SessionSource.Weakness,
        val pattern: String,
        val size: Int,
        val mix: Boolean,
    ) : NewSession

    @Serializable
    @SerialName("openings")
    data class Openings(@Serializable(with = SessionSourceCodec::class) val source: SessionSource) : NewSession
}

@Serializable
data class BankQueryFilter(
    val theme: String? = null,
    @Serializable(with = GamePhaseCodec::class) val phase: GamePhase? = null,
    @Serializable(with = BankSourceCodec::class) val source: BankSource? = null,
)

/** For [NewSession.Bank]; null when nothing is filtered, as the server wants it. */
fun BankFilter.forNewSession(): BankQueryFilter? = if (isEmpty) null else BankQueryFilter(theme, phase, source)

@Serializable(with = EmptySession.Codec::class)
enum class EmptySession(override val key: String) : WireKey {
    CaughtUp("caughtup"),
    CapReached("cap_reached"),
    NothingMatches("nothing_matches"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<EmptySession>("EmptySession", entries, Unknown)
}

/** `POST /api/train/sessions`, `GET /api/train/sessions/{ref}`. */
@Serializable
data class TrainSession(
    val ref: String,
    val kind: SessionKind = SessionKind.Unknown,
    val status: SessionState = SessionState.Unknown,
    val theme: ThemeRef? = null,
    val items: LenientList<TrainItem> = emptyList(),
    val resumeIndex: Int = 0,
    val queueLabels: LenientList<QueueLabel> = emptyList(),
    val header: SessionHeader = SessionHeader(),
    val capRemaining: Int? = null,
    val countsTowardCap: Boolean = false,
    /** More items come with `extend`. */
    val stream: Boolean = false,
    val targetCount: Int? = null,
    val themes: LenientList<ThemeOption>? = null,
    /** The rating range became wider, because too few puzzles fitted. */
    val widened: RatingRange? = null,
    /** Why there are no items. */
    val empty: EmptySession? = null,
)

@Serializable
data class QueueLabel(val itemId: String, val label: String)

/** [title]: the headline of the runner, such as "Mistake Bank". */
@Serializable
data class SessionHeader(val title: String = "", val solveStreak: Int = 0, val rating: PuzzleRating? = null)

/** The Glicko-2 numbers, to show a new rating before the server answers. */
@Serializable
data class PuzzleRating(val value: Double, val rd: Double, val vol: Double, val provisional: Boolean = false)

@Serializable
data class RatingRange(val from: Int, val to: Int)

@Serializable(with = ItemKind.Codec::class)
enum class ItemKind(override val key: String) : WireKey {
    Mistake("mistake"),
    ReviewPosition("review_position"),
    Puzzle("puzzle"),
    OpeningLine("opening_line"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ItemKind>("ItemKind", entries, Unknown)
}

/** One position to solve. */
@Serializable
data class TrainItem(
    val itemId: String,
    val kind: ItemKind = ItemKind.Unknown,
    /** 2: it came back after "Again". */
    val pass: Int = 1,
    val cardRef: String? = null,
    val puzzleId: String? = null,
    val fen: String,
    /** Moves the board plays before it is your turn. */
    val setup: List<String> = emptyList(),
    val lastMove: SquarePair? = null,
    /** Your moves and the answers, in turn. */
    val solution: List<String> = emptyList(),
    /** Other first moves that count. */
    val accept: List<String> = emptyList(),
    val orient: Side = Side.WHITE,
    val theme: ThemeRef,
    val rating: Int? = null,
    val sourceLabel: String = "",
    val context: ItemContext? = null,
    val text: ItemText = ItemText(),
    val preview: GradePreviews? = null,
    /** The intervals when it comes back in this session. */
    val previewAfterAgain: GradePreviews? = null,
    val cardReps: Int? = null,
    val mastery: Int? = null,
    /** With [ItemKind.OpeningLine]. */
    val opening: OpeningDrill? = null,
)

@Serializable
data class ItemContext(
    val gameRef: String,
    val gamePly: Int? = null,
    val gameLabel: String = "",
    val playedUci: String = "",
    val playedSan: String = "",
    val judgement: Judgement = Judgement.Unknown,
    val costText: String = "",
)

@Serializable
data class ItemText(
    val hint: String = "",
    val stepHints: List<String> = emptyList(),
    val look: String? = null,
    val correct: String = "",
    val wrongGameMove: String? = null,
    val verified: Boolean = false,
)

/** The four buttons of the spaced repetition. */
@Serializable(with = Grade.Codec::class)
enum class Grade(override val key: String) : WireKey {
    Again("again"),
    Hard("hard"),
    Good("good"),
    Easy("easy"),
    ;

    internal object Codec : WireEnumSerializer<Grade>("Grade", entries, Again)
}

@Serializable
data class GradePreviews(val again: IntervalPreview, val hard: IntervalPreview, val good: IntervalPreview, val easy: IntervalPreview) {
    operator fun get(grade: Grade): IntervalPreview = when (grade) {
        Grade.Again -> again
        Grade.Hard -> hard
        Grade.Good -> good
        Grade.Easy -> easy
    }
}

@Serializable
data class IntervalPreview(val label: String, val due: String = "", val days: Double = 0.0)

/** Body of `POST /api/train/sessions/{ref}/extend`: [after] is the last item the app has. */
@Serializable
data class ExtendRequest(val after: String)

@Serializable
data class ExtendedSession(val items: LenientList<TrainItem> = emptyList(), val stream: Boolean = false)

@Serializable(with = EndReason.Codec::class)
enum class EndReason(override val key: String) : WireKey {
    Done("done"),
    User("user"),
    Timeout("timeout"),
    ;

    internal object Codec : WireEnumSerializer<EndReason>("EndReason", entries, User)
}

@Serializable
data class EndRequest(val reason: EndReason)

/** `POST /api/train/sessions/{ref}/end`, `GET /api/train/sessions/{ref}?include=summary`. */
@Serializable
data class SessionSummary(
    val ref: String,
    /** `default` or `perfect`. */
    val variant: String = "default",
    val kind: SessionKind = SessionKind.Unknown,
    val eyebrow: String = "",
    val title: String = "",
    val subtitle: String = "",
    val stats: SessionStats = SessionStats(),
    val grades: LenientList<GradeCount> = emptyList(),
    val themes: LenientList<Facet> = emptyList(),
    val milestone: SessionMilestone? = null,
    val rating: RatingDelta? = null,
    val next: SessionNext = SessionNext(),
    val graded: Int = 0,
)

@Serializable
data class SessionStats(
    val solved: Int = 0,
    val total: Int = 0,
    val firstTry: Int = 0,
    val withHint: Int = 0,
    val skipped: Int = 0,
)

@Serializable
data class GradeCount(val grade: Grade, val n: Int = 0, val intervalLabel: String = "")

/** [kind]: `theme`, `perfect` or `streak`. */
@Serializable
data class SessionMilestone(val kind: String, val label: String)

@Serializable
data class RatingDelta(val value: Int, val delta: Int = 0)

@Serializable
data class SessionNext(val puzzles: NextPuzzles = NextPuzzles(), val lesson: LessonCard? = null)

@Serializable
data class NextPuzzles(val href: String = "", val note: String = "")

// Attempts

/**
 * One solved or failed item. The server keeps each [clientAttemptId] once, so it can be sent again and again. Put it in the
 * outbox with `TrainingOutbox.entry`. The fields without a default are always sent, also when they are null.
 */
@Serializable
data class Attempt(
    val clientAttemptId: String,
    val sessionRef: String?,
    val itemId: String?,
    val cardRef: String?,
    val puzzleId: String?,
    val kind: ItemKind,
    val solved: Boolean,
    val firstTry: Boolean,
    /** 0 to 2. */
    val hintsUsed: Int,
    val wrongMovesUci: List<String>,
    val solutionShown: Boolean,
    val timeMs: Long,
    /** The button the member pressed; null for puzzles and practice. */
    val grade: Grade?,
    val suggestedGrade: Grade,
    /** `cardReps` of the item: the server refuses an attempt on an older state of the card. */
    val cardReps: Int?,
    val reviewedAt: String,
    @EncodeDefault(NEVER)
    val stale: Boolean? = null,
)

@Serializable
data class AttemptBatch(val attempts: List<Attempt>)

@Serializable(with = AttemptStatus.Codec::class)
enum class AttemptStatus(override val key: String) : WireKey {
    Ok("ok"),
    Duplicate("duplicate"),
    Conflict("conflict"),
    Rejected("rejected"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<AttemptStatus>("AttemptStatus", entries, Unknown)
}

@Serializable
data class AttemptResult(
    val clientAttemptId: String,
    val status: AttemptStatus = AttemptStatus.Unknown,
    /** `too_old`, `not_found` or `bad_item`. */
    val reason: String? = null,
    val card: GradedCard? = null,
    val rating: PuzzleRatingChange? = null,
    val solveStreak: Int? = null,
    val dayStreak: Int? = null,
    val theme: ThemeProgress? = null,
)

/** [requeued]: it comes back in this session. */
@Serializable
data class GradedCard(
    val ref: String,
    val due: String = "",
    val dueLabel: String = "",
    val mastery: Int = 0,
    val reps: Int = 0,
    val scheduled: Boolean = false,
    val requeued: Boolean = false,
)

@Serializable
data class PuzzleRatingChange(val value: Int, val delta: Int = 0, val provisional: Boolean = false)

/** [milestone]: 50, 70 or 90, when it was just reached. */
@Serializable
data class ThemeProgress(val key: String, val pct: Int? = null, val milestone: Int? = null)

@Serializable
data class AttemptResults(
    val results: LenientList<AttemptResult> = emptyList(),
    val capRemaining: Int = 0,
    val planDone: Int = 0,
    val bankDue: Int = 0,
    val rating: PuzzleRating? = null,
)

// Cards and preferences

/** Body of `POST /api/train/cards/{ref}/skip`: null outside a session. */
@Serializable
data class SkipRequest(val sessionRef: String?)

@Serializable
data class SkippedCard(val suspendedUntil: String = "", val label: String = "")

/** `GET /api/train/prefs`. */
@Serializable
data class TrainPrefs(
    val timeZone: String,
    val dayStartHour: Int = 0,
    val releaseHour: Int = 0,
    val bankDailyCap: Int = 0,
    val newPerDay: Int = 0,
    val autoGrade: Boolean = false,
)

/** Body of `PATCH /api/train/prefs`: only what changes. */
@Serializable
data class TrainPrefsChange(
    val timeZone: String? = null,
    /** 0 to 6. */
    val dayStartHour: Int? = null,
    /** 5 to 12. */
    val releaseHour: Int? = null,
    /** 5 to 30. */
    val bankDailyCap: Int? = null,
    /** 0 to 30, not above [bankDailyCap]. */
    val newPerDay: Int? = null,
    val autoGrade: Boolean? = null,
)
