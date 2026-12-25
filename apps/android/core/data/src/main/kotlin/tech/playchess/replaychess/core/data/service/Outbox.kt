package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.Attempt
import tech.playchess.replaychess.core.data.model.AttemptResults
import tech.playchess.replaychess.core.data.model.DrillResult
import tech.playchess.replaychess.core.data.model.DrillSaved
import tech.playchess.replaychess.core.data.model.LessonEntryPoint
import tech.playchess.replaychess.core.data.model.LessonEvent
import tech.playchess.replaychess.core.data.model.LessonSaved
import tech.playchess.replaychess.core.data.model.ProgressUpdate
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.RcJsonWithNulls
import tech.playchess.replaychess.core.data.model.isoMillis

/**
 * Work done on the phone that the server must still get: training attempts, lesson events, drill results (`07` section 9,
 * `09`), and the walk through the key moments of a review (`08`). It survives a restart. Each account has its own queue, and a queue is only ever sent with that account's token.
 */
interface Outbox {
    /** Entries of the signed-in account that wait. */
    val waiting: StateFlow<Int>

    /** What the server answered, for the screen that waits for it. Nothing is replayed to a new collector. */
    val results: Flow<OutboxResult>

    /** What still waits in one stream, oldest first: a session that is opened again counts these as done (`07` section 6.4). */
    suspend fun entries(stream: String): List<OutboxEntry>

    /** Saves the entry, then sends in the background. An entry with the same id replaces the old one. */
    suspend fun add(entry: OutboxEntry)

    /** Sends everything now, in order. True when the queue is empty at the end. */
    suspend fun flush(timeoutMillis: Long = 3_000): Boolean

    /** Deletes the queue of the signed-in account: sign-out, after a last [flush]. */
    suspend fun clear()
}

sealed interface OutboxResult {
    /** Today, the bank, home and the weakness profile are out of date now. */
    data class Training(val results: AttemptResults) : OutboxResult

    data class Lesson(val slug: String, val runId: String, val saved: LessonSaved) : OutboxResult

    data class Drill(val openingSlug: String, val clientAttemptId: String, val saved: DrillSaved) : OutboxResult

    /** The server will never take these; they are deleted. */
    data class Refused(val stream: String, val ids: List<String>, val error: ApiError) : OutboxResult

    /** 402: the queue stays and waits for a membership. */
    data class NeedsMembership(val error: ApiError) : OutboxResult
}

@Serializable
data class OutboxEntry(
    /** The id the server uses to ignore a repeat: `clientAttemptId`, or `runId:seq` of a lesson. */
    val id: String,
    /** Which endpoint takes it. Entries of one [stream] are sent in order and in batches. */
    val stream: String,
    /** What to send. */
    val payload: JsonObject,
    /** When it happened, on the server clock. */
    val at: Long,
) {
    companion object {
        const val STREAM_TRAINING = "training"
        const val STREAM_LESSON = "lesson"
        const val STREAM_DRILL = "drill"
        const val STREAM_REVIEW = "review"
    }
}

/** Attempts of a training session: `POST /api/train/attempts`. */
object TrainingOutbox {
    fun entry(attempt: Attempt): OutboxEntry = OutboxEntry(
        id = attempt.clientAttemptId.lowercase(),
        stream = OutboxEntry.STREAM_TRAINING,
        // Its nulls are part of the contract.
        payload = RcJsonWithNulls.encodeToJsonElement(Attempt.serializer(), attempt).jsonObject,
        at = attempt.reviewedAt.isoMillis() ?: System.currentTimeMillis(),
    )

    fun attemptOf(entry: OutboxEntry): Attempt = RcJson.decodeFromJsonElement(Attempt.serializer(), entry.payload)
}

/** Events of one run through a lesson: `POST /api/learn/lessons/{slug}/progress`. */
object LessonOutbox {
    /** Of [LessonEvent.Position] only the last one of a run is kept: the others say nothing more. [at]: on the server clock. */
    fun entry(slug: String, runId: String, event: LessonEvent, at: Long, from: LessonEntryPoint? = null): OutboxEntry = OutboxEntry(
        id = if (event is LessonEvent.Position) "$runId:position" else "$runId:${event.seq}",
        stream = OutboxEntry.STREAM_LESSON,
        payload = buildJsonObject {
            put(SLUG, slug)
            put(RUN, runId)
            put(EVENT, RcJson.encodeToJsonElement(LessonEvent.serializer(), event))
            from?.let { put(FROM, it.key) }
        },
        at = at,
    )

    internal const val SLUG = "slug"
    internal const val RUN = "runId"
    internal const val EVENT = "event"
    internal const val FROM = "from"
}

/** Results of a line drill: `POST /api/learn/openings/{slug}/drill`. */
object DrillOutbox {
    fun entry(openingSlug: String, result: DrillResult): OutboxEntry = OutboxEntry(
        id = result.clientAttemptId,
        stream = OutboxEntry.STREAM_DRILL,
        payload = buildJsonObject {
            put(SLUG, openingSlug)
            put(RESULT, RcJson.encodeToJsonElement(DrillResult.serializer(), result))
        },
        at = result.reviewedAt.isoMillis() ?: System.currentTimeMillis(),
    )

    internal const val SLUG = "slug"
    internal const val RESULT = "result"
}

/**
 * What someone did in the key moments of a review: `PATCH /api/review/{ref}/progress`, and `POST /api/review/{ref}/complete` at
 * the end. They are sent one after the other in their order, and [Outbox.results] says nothing about them.
 */
object ReviewOutbox {
    /** [number]: another one for every update of this review. [at]: on the server clock. */
    fun progress(ref: String, number: String, update: ProgressUpdate, at: Long): OutboxEntry = OutboxEntry(
        id = "review:$ref:$number",
        stream = OutboxEntry.STREAM_REVIEW,
        payload = buildJsonObject {
            put(REF, ref)
            put(UPDATE, RcJson.encodeToJsonElement(ProgressUpdate.serializer(), update))
        },
        at = at,
    )

    fun finish(ref: String, at: Long): OutboxEntry =
        OutboxEntry("review:$ref:complete", OutboxEntry.STREAM_REVIEW, buildJsonObject { put(REF, ref) }, at)

    internal const val REF = "ref"
    internal const val UPDATE = "update"
}
