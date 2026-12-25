package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.LearnApi
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.model.ProgressUpdate
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.store.OutboxFile
import tech.playchess.replaychess.core.data.store.OutboxRow

/** Asks the system to run the outbox when there is a network, also after the app was closed. */
internal fun interface OutboxSchedule {
    fun runLater()
}

/**
 * [Outbox] over the database (`07` section 9). One coroutine sends, one batch after the other. The entries of an account are
 * only sent with the token of that account: `ApiRequest.account` makes sure of it.
 */
internal class AccountOutbox(
    private val api: ApiClient,
    private val auth: AuthProvider,
    private val file: OutboxFile,
    private val schedule: OutboxSchedule,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val now: () -> Long = System::currentTimeMillis,
) : Outbox {
    private val count = MutableStateFlow(0)
    private val answers = MutableSharedFlow<OutboxResult>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val waiting: StateFlow<Int> = count.asStateFlow()
    override val results: Flow<OutboxResult> = answers.asSharedFlow()

    private val lock = Any()
    private var sender: Job? = null
    private var timer: Job? = null

    /** Ends a pause between two tries. */
    private val hurry = Channel<Unit>(Channel.CONFLATED)

    /** Without a membership every try fails: only a new trigger from outside tries again. */
    @Volatile
    var needsMembership = false
        private set

    init {
        scope.launch {
            auth.user.collectLatest { user -> withContext(io) { count.value = user.accountId?.let(file::count) ?: 0 } }
        }
    }

    override suspend fun entries(stream: String): List<OutboxEntry> = withContext(io) {
        auth.user.value.accountId?.let { file.rows(it, stream).map(OutboxRow::entry) }.orEmpty()
    }

    override suspend fun add(entry: OutboxEntry) {
        val account = auth.user.value.accountId ?: return
        withContext(io) {
            file.put(account, entry)
            count.value = file.count(account)
        }
        // A grade and a drill change what the screen shows. The events of a lesson can wait for each other.
        if (entry.stream != OutboxEntry.STREAM_LESSON || count.value >= ENOUGH) return start()
        synchronized(lock) {
            timer?.cancel()
            timer = scope.launch {
                delay(QUIET_MILLIS)
                start()
            }
        }
    }

    override suspend fun flush(timeoutMillis: Long): Boolean {
        withTimeoutOrNull(timeoutMillis) {
            // The system may have started the app only for this.
            auth.user.first { it !is AuthUser.Loading }
            wake()
            synchronized(lock) { sender }?.join()
        }
        val account = auth.user.value.accountId ?: return true
        return withContext(io) { file.count(account) } == 0
    }

    override suspend fun clear() {
        auth.user.value.accountId?.let { clear(it) }
    }

    suspend fun clear(account: String) {
        synchronized(lock) { sender.also { timer?.cancel() } }?.cancelAndJoin()
        withContext(io) { file.clear(account) }
        count.value = 0
    }

    /** Sends what waits, unless that is already going on. */
    private fun start() = synchronized(lock) {
        timer?.cancel()
        if (sender?.isActive != true) {
            sender = scope.launch(io, CoroutineStart.LAZY) { sendAll() }.also(Job::start)
        }
    }

    /** The network is back, or the app was opened: a pause that is going on ends. */
    fun wake() {
        start()
        hurry.trySend(Unit)
    }

    /** The app goes to the background, where it may be stopped at any time. */
    fun handOver() {
        if (auth.user.value !is AuthUser.Known || count.value == 0) return
        if (!needsMembership) schedule.runLater()
        start()
    }

    private suspend fun sendAll() {
        val account = (auth.user.value as? AuthUser.Known)?.id ?: return
        var failures = 0
        var refusals = 0
        var oneByOne = false
        needsMembership = false
        while (true) {
            val rows = file.rows(account)
            count.value = rows.size
            val batch = batchOf(rows, oneByOne) ?: return
            val error = try {
                val result = send(account, batch)
                file.remove(account, batch)
                if (result != null) answers.tryEmit(result)
                failures = 0
                refusals = 0
                continue
            } catch (e: ApiException) {
                e.error
            }
            when (error.verdict(batch.first().entry.stream)) {
                Verdict.Drop -> drop(account, error, rowsOfRun(rows, batch))
                Verdict.OneByOne -> {
                    if (batch.size == 1) drop(account, error, batch)
                    oneByOne = batch.size > 1
                }
                Verdict.NeedsMembership -> {
                    needsMembership = true
                    answers.tryEmit(OutboxResult.NeedsMembership(error))
                    return
                }
                Verdict.NewToken -> if (refusals++ == 0) pause(AFTER_REFUSAL_MILLIS) else return schedule.runLater()
                Verdict.Wait -> {
                    val wait = (error.retryAfterSeconds ?: 60) * 1_000L
                    if (wait > LONGEST_WAIT_MILLIS || failures++ >= PAUSES_MILLIS.size) return schedule.runLater()
                    pause(wait)
                }
                Verdict.TryAgain ->
                    if (failures < PAUSES_MILLIS.size) pause(PAUSES_MILLIS[failures++]) else return schedule.runLater()
            }
        }
    }

    private suspend fun pause(millis: Long) {
        // An older trigger was for the request that has just failed.
        hurry.tryReceive()
        withTimeoutOrNull(millis) { hurry.receive() }
    }

    private fun drop(account: String, error: ApiError, rows: List<OutboxRow>) {
        file.remove(account, rows)
        answers.tryEmit(OutboxResult.Refused(rows.first().entry.stream, rows.map { it.entry.id }, error))
    }

    /** The next request: entries of one kind, for a lesson of one run. */
    private fun batchOf(rows: List<OutboxRow>, oneByOne: Boolean): List<OutboxRow>? {
        val first = rows.firstOrNull() ?: return null
        if (oneByOne) return listOf(first)
        val same = rows.filter { it.entry.stream == first.entry.stream }
        return when (first.entry.stream) {
            OutboxEntry.STREAM_TRAINING -> {
                var size = 0
                same.take(MOST_ATTEMPTS).takeWhile { row ->
                    size += row.entry.payload.toString().encodeToByteArray().size + STALE_SIZE
                    size <= LARGEST_BATCH_BYTES
                }.ifEmpty { listOf(first) }
            }
            OutboxEntry.STREAM_LESSON -> rowsOfRun(same, listOf(first)).take(MOST_EVENTS)
            else -> listOf(first)
        }
    }

    private fun rowsOfRun(rows: List<OutboxRow>, batch: List<OutboxRow>): List<OutboxRow> {
        val run = batch.first().entry
        if (run.stream != OutboxEntry.STREAM_LESSON) return batch
        return rows.filter { row ->
            row.entry.stream == run.stream && RUN_KEYS.all { row.entry.payload[it] == run.payload[it] }
        }
    }

    /** Null: nobody waits for this answer. */
    private suspend fun send(account: String, batch: List<OutboxRow>): OutboxResult? {
        val payloads = batch.map { it.entry.payload }
        val first = payloads.first()
        return when (val stream = batch.first().entry.stream) {
            OutboxEntry.STREAM_TRAINING -> {
                val attempts = batch.map { row -> if (now() - row.entry.at > STALE_MILLIS) row.entry.payload.with("stale", true) else row.entry.payload }
                OutboxResult.Training(api.send(TrainApi.attempts(attempts).copy(account = account)).data)
            }
            OutboxEntry.STREAM_LESSON -> {
                val slug = first.text(LessonOutbox.SLUG)
                val body = buildJsonObject {
                    put(LessonOutbox.RUN, first.text(LessonOutbox.RUN))
                    put("events", JsonArray(payloads.mapNotNull { it[LessonOutbox.EVENT] }.sortedBy { it.jsonObject.text("seq").toIntOrNull() }))
                    payloads.firstNotNullOfOrNull { it[LessonOutbox.FROM] }?.let { put(LessonOutbox.FROM, it) }
                }
                OutboxResult.Lesson(slug, first.text(LessonOutbox.RUN), api.send(LearnApi.saveEvents(slug, body).copy(account = account)).data)
            }
            OutboxEntry.STREAM_DRILL -> {
                val slug = first.text(DrillOutbox.SLUG)
                val result = first[DrillOutbox.RESULT]?.jsonObject ?: JsonObject(emptyMap())
                val saved = api.send(LearnApi.saveDrill(slug, result).copy(account = account, timeoutMillis = DRILL_TIMEOUT_MILLIS)).data
                OutboxResult.Drill(slug, batch.first().entry.id, saved)
            }
            OutboxEntry.STREAM_REVIEW -> {
                val ref = first.text(ReviewOutbox.REF)
                val update = first[ReviewOutbox.UPDATE]?.let { RcJson.decodeFromJsonElement(ProgressUpdate.serializer(), it) }
                if (update != null) {
                    api.send(ReviewApi.saveProgress(ref, update).copy(account = account))
                } else {
                    api.send(ReviewApi.finish(ref).copy(account = account))
                }
                null
            }
            // Written by a newer version of the app that was replaced by this one.
            else -> throw ApiException(ApiError(ApiErrorCode.VALIDATION_FAILED, "No such stream: $stream", 400))
        }
    }

    private enum class Verdict { TryAgain, Wait, NewToken, NeedsMembership, OneByOne, Drop }

    private fun ApiError.verdict(stream: String): Verdict = when {
        status == 402 -> Verdict.NeedsMembership
        status == 401 || code == ApiErrorCode.UNAUTHORIZED -> Verdict.NewToken
        status == 429 -> Verdict.Wait
        // A lesson that was edited or taken away, an opening without a drill: the whole run is worth nothing.
        stream != OutboxEntry.STREAM_TRAINING && (status == 404 || status == 409) -> Verdict.Drop
        status == 400 || status == 413 || status == 422 -> Verdict.OneByOne
        else -> Verdict.TryAgain
    }

    private fun JsonObject.with(name: String, value: Boolean) = JsonObject(this + (name to JsonPrimitive(value)))

    private fun JsonObject.text(name: String): String = this[name]?.jsonPrimitive?.contentOrNull.orEmpty()

    private companion object {
        const val ENOUGH = 3
        const val QUIET_MILLIS = 4_000L
        const val MOST_ATTEMPTS = 50
        const val MOST_EVENTS = 20
        const val LARGEST_BATCH_BYTES = 65_536 - 64
        const val STALE_SIZE = ",\"stale\":true,".length
        const val STALE_MILLIS = 14L * 24 * 60 * 60 * 1_000
        const val DRILL_TIMEOUT_MILLIS = 10_000L
        const val AFTER_REFUSAL_MILLIS = 2_000L
        const val LONGEST_WAIT_MILLIS = 120_000L
        val PAUSES_MILLIS = listOf(1_000L, 4_000L, 15_000L)
        val RUN_KEYS = listOf(LessonOutbox.SLUG, LessonOutbox.RUN)
    }
}
