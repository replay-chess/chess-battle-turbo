package tech.playchess.replaychess.core.data.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.DeserializationStrategy
import tech.playchess.replaychess.core.data.http.OpenStream
import tech.playchess.replaychess.core.data.http.StreamSource
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachDone
import tech.playchess.replaychess.core.data.model.CoachFailure
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachMeta
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.CoachRetraction
import tech.playchess.replaychess.core.data.model.CoachWork
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.StreamedSentence
import javax.inject.Inject

/** One step of an answer of the coach. */
sealed interface CoachEvent {
    /** Always first. */
    data class Started(val meta: CoachMeta) : CoachEvent

    data class Working(val work: CoachWork) : CoachEvent

    data class Sentence(val sentence: StreamedSentence) : CoachEvent

    /** Belongs to the sentence `annotation.i`, which has come before. */
    data class Annotated(val annotation: CoachAnnotation) : CoachEvent

    data class Retracted(val retraction: CoachRetraction) : CoachEvent

    /** This text instead of the answer. */
    data class FellBack(val fallback: CoachFallback) : CoachEvent

    data class Quota(val quota: CoachQuota) : CoachEvent

    /** The end. */
    data class Finished(val done: CoachDone) : CoachEvent

    /** The end, without an answer. */
    data class Failed(val failure: CoachFailure) : CoachEvent
}

/**
 * Asks the coach and reads the answer while it is written (`01` section 8).
 *
 * The flow ends after [CoachEvent.Finished] or [CoachEvent.Failed]. It throws [ApiException] when the question is refused, and
 * with the code `network` or `timeout` when the line dies in between: then ask for `CoachApi.message`, because the server may
 * have finished the answer. Cancelling the collector cuts the line, which can stop the answer.
 */
class CoachStream @Inject internal constructor(private val source: StreamSource) {
    fun ask(question: CoachQuestion): Flow<CoachEvent> = run(CoachApi.ask(question))

    /** Another answer to the same question, for a message with `retryable`. */
    fun retry(coachMessageRef: String): Flow<CoachEvent> = run(CoachApi.retry(coachMessageRef))

    private fun run(request: ApiRequest<*>): Flow<CoachEvent> = flow {
        coroutineScope {
            val attempts = Attempts(this, request)
            try {
                val last = attempts.first().events.mapNotNull(::read)
                    .onEach { emit(it) }
                    .firstOrNull { it is CoachEvent.Finished || it is CoachEvent.Failed }
                if (last == null) throw ApiException(ApiError(ApiErrorCode.NETWORK, "The answer broke off"))
            } finally {
                attempts.close()
            }
        }
    }

    /**
     * Sends the question once more when no headers came after 4 s, or 1 s after a broken connection. The same `clientId` makes
     * the server answer once. The slower one stays open until the end: closing it can stop the answer that the other one reads.
     */
    private inner class Attempts(private val scope: CoroutineScope, private val request: ApiRequest<*>) {
        private val results = Channel<Result<OpenStream>>(Channel.UNLIMITED)
        private val open = mutableListOf<OpenStream>()
        private val jobs = mutableListOf<Job>()
        private var running = 0
        private var sent = 0

        suspend fun first(): OpenStream {
            start()
            while (true) {
                val result = if (sent < MOST_ATTEMPTS) withTimeoutOrNull(NO_HEADERS_MILLIS) { results.receive() } else results.receive()
                if (result == null) {
                    start()
                    continue
                }
                running--
                val error = result.exceptionOrNull() ?: return result.getOrThrow()
                if (running > 0) continue
                if (error !is ApiException || !error.mayRepeat || sent >= MOST_ATTEMPTS) throw error
                delay(REPEAT_AFTER_MILLIS)
                start()
            }
        }

        private fun start() {
            sent++
            running++
            jobs += scope.launch {
                val result = try {
                    Result.success(source.open(request).also { synchronized(open) { open += it } })
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiException) {
                    Result.failure(e)
                }
                results.send(result)
            }
        }

        fun close() {
            jobs.forEach(Job::cancel)
            synchronized(open) { open.forEach(OpenStream::close) }
        }

        private val ApiException.mayRepeat: Boolean get() = error.isConnectionProblem || error.status >= 500
    }

    /** Null for an event this version does not know, or cannot read. */
    private fun read(event: ServerEvent): CoachEvent? = when (event.name) {
        "meta" -> event.data(CoachMeta.serializer())?.let(CoachEvent::Started)
        "status" -> event.data(CoachWork.serializer())?.let(CoachEvent::Working)
        "sentence" -> event.data(StreamedSentence.serializer())?.let(CoachEvent::Sentence)
        "annotation" -> event.data(CoachAnnotation.serializer())?.let(CoachEvent::Annotated)
        "retract" -> event.data(CoachRetraction.serializer())?.let(CoachEvent::Retracted)
        "fallback" -> event.data(CoachFallback.serializer())?.let(CoachEvent::FellBack)
        "quota" -> event.data(CoachQuota.serializer())?.let(CoachEvent::Quota)
        "done" -> CoachEvent.Finished(event.data(CoachDone.serializer()) ?: CoachDone())
        "error" -> CoachEvent.Failed(event.data(CoachFailure.serializer()) ?: CoachFailure())
        else -> null
    }

    private fun <T> ServerEvent.data(type: DeserializationStrategy<T>): T? =
        runCatching { RcJson.decodeFromString(type, data) }.getOrNull()

    private companion object {
        const val MOST_ATTEMPTS = 2
        const val NO_HEADERS_MILLIS = 4_000L
        const val REPEAT_AFTER_MILLIS = 1_000L
    }
}
