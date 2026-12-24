@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator
import tech.playchess.replaychess.core.chess.rules.Side

@Serializable(with = LessonStatus.Codec::class)
enum class LessonStatus(override val key: String) : WireKey {
    NotStarted("not_started"),
    InProgress("in_progress"),
    Completed("completed"),
    ;

    internal object Codec : WireEnumSerializer<LessonStatus>("LessonStatus", entries, NotStarted)
}

@Serializable(with = CheckpointResult.Codec::class)
enum class CheckpointResult(override val key: String) : WireKey {
    FirstTry("first_try"),
    AfterWrong("after_wrong"),
    Hint("hint"),
    Shown("shown"),
    ;

    internal object Codec : WireEnumSerializer<CheckpointResult>("CheckpointResult", entries, Shown)
}

/** `GET /api/learn/lessons/{slug}`. [progress] null: never opened. */
@Serializable
data class LessonDetail(val lesson: Lesson, val progress: LessonProgress? = null)

@Serializable
data class Lesson(
    val slug: String,
    val title: String,
    val idea: String = "",
    val legend: LessonLegend,
    val event: String = "",
    val year: Int = 0,
    val whiteName: String = "",
    val blackName: String = "",
    val legendColor: Side = Side.WHITE,
    val orient: Side = Side.WHITE,
    val startPly: Int = 0,
    val endPly: Int = 0,
    val startFen: String,
    val steps: List<LessonStep> = emptyList(),
    val intro: String = "",
    val story: String = "",
    val outro: String = "",
    val durationSec: Int = 0,
    /** Send it with the start event: progress of another version is refused. */
    val contentVersion: Int = 1,
    val legendIndex: LessonIndex = LessonIndex(),
    val playItOut: PlayItOut? = null,
)

@Serializable
data class LessonLegend(val slug: String, val short: String = "", val name: String = "")

@Serializable
data class LessonIndex(val order: Int = 0, val total: Int = 0)

@Serializable
data class PlayItOut(val positionSlug: String, val fromMove: Int = 1)

/** One move. [fen]: the position after it. */
@Serializable
data class LessonStep(
    val ply: Int,
    val san: String,
    val uci: String,
    val fen: String,
    val narration: String? = null,
    val checkpoint: LessonCheckpoint? = null,
)

/** The member finds this move. [alsoAccept]: other moves that count, in SAN. */
@Serializable
data class LessonCheckpoint(
    val prompt: String,
    val hint: String = "",
    val correctText: String = "",
    val badge: String = "",
    val alsoAccept: List<String> = emptyList(),
)

@Serializable
data class LessonProgress(
    val status: LessonStatus = LessonStatus.NotStarted,
    val lastPly: Int? = null,
    val contentVersion: Int = 1,
    val bestStars: Int = 0,
    val lastStars: Int = 0,
    val attempts: Int = 0,
    /** Ply to result. */
    val checkpoints: Map<String, CheckpointResult> = emptyMap(),
)

/** `GET /api/learn/progress`. */
@Serializable
data class LessonProgressSummary(val legends: LenientList<LegendProgress> = emptyList())

@Serializable
data class LegendProgress(
    val legendSlug: String,
    val legendShort: String = "",
    val done: Int = 0,
    val total: Int = 0,
    val nextSlug: String? = null,
    val lessons: LenientList<LessonState> = emptyList(),
)

@Serializable
data class LessonState(val slug: String, val status: LessonStatus = LessonStatus.NotStarted, val bestStars: Int = 0)

/**
 * What happened in a lesson. [seq] counts from 1 in one run. Put it in the outbox with `LessonOutbox.entry`: the outbox
 * makes the batches of `POST /api/learn/lessons/{slug}/progress`.
 */
@Serializable
@JsonClassDiscriminator("type")
sealed interface LessonEvent {
    val seq: Int

    @Serializable
    @SerialName("start")
    data class Start(override val seq: Int, val resume: Boolean, val contentVersion: Int) : LessonEvent

    @Serializable
    @SerialName("checkpoint")
    data class Checkpoint(override val seq: Int, val ply: Int, val result: CheckpointResult) : LessonEvent

    @Serializable
    @SerialName("position")
    data class Position(override val seq: Int, val ply: Int) : LessonEvent

    @Serializable
    @SerialName("complete")
    data class Complete(
        override val seq: Int,
        val hints: Int,
        val shown: Int,
        val firstTry: Int,
        val durationMs: Long,
    ) : LessonEvent
}

/** Where a lesson was opened from. */
@Serializable(with = LessonEntryPoint.Codec::class)
enum class LessonEntryPoint(override val key: String) : WireKey {
    Legend("legend"),
    Guide("guide"),
    Train("train"),
    Plan("plan"),
    Home("home"),
    Summary("summary"),
    Bank("bank"),
    Weakness("weakness"),
    ;

    internal object Codec : WireEnumSerializer<LessonEntryPoint>("LessonEntryPoint", entries, Legend)
}

/** Body of `POST /api/learn/lessons/{slug}/progress`: up to 20 events of one run. */
@Serializable
data class LessonEvents(val runId: String, val events: List<LessonEvent>, val from: LessonEntryPoint? = null)

@Serializable
data class LessonSaved(
    val status: LessonStatus = LessonStatus.NotStarted,
    val lastPly: Int? = null,
    /** Only after the end: 1 to 3. */
    val stars: Int? = null,
    val bestStars: Int = 0,
    val attempts: Int = 0,
    /** `first_lesson`, or null. */
    val milestone: String? = null,
    val next: NextLesson? = null,
    val planDone: Int = 0,
)

@Serializable
data class NextLesson(val slug: String, val title: String = "", val legendShort: String = "")

/** The line of an opening to play from memory. */
@Serializable
data class OpeningDrill(
    val slug: String,
    val eco: String = "",
    val name: String,
    val startFen: String,
    val userColor: Side = Side.WHITE,
    val plies: OpeningPlies = OpeningPlies(),
    val ideas: List<String?> = emptyList(),
    val intro: String = "",
)

/** Body of `POST /api/learn/openings/{slug}/drill`. The same [clientAttemptId] is counted once. */
@Serializable
data class DrillResult(
    val clientAttemptId: String,
    val mistakes: Int,
    val hintsUsed: Int,
    val timeMs: Long,
    val reviewedAt: String,
)

@Serializable
data class DrillSaved(val card: DrillCard)

@Serializable
data class DrillCard(
    val ref: String,
    val due: String,
    val dueLabel: String = "",
    val created: Boolean = false,
    val rescheduled: Boolean = false,
)
