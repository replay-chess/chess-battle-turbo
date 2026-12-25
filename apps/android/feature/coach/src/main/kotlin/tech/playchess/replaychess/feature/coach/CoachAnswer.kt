package tech.playchess.replaychess.feature.coach

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachCheck
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachMessage
import tech.playchess.replaychess.core.data.model.CoachMessageStatus
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.model.CoachRole

/** What the coach answered, or what is there of it so far. Only checked sentences ever get here. */
@Immutable
internal data class CoachAnswer(
    /** The message's reference. Null until the server has begun. */
    val ref: String? = null,
    /** The board the answer is about. */
    val ply: Int? = null,
    val sentences: List<Sentence> = emptyList(),
    val state: State,
    val isVerified: Boolean = false,
    /** The same answer as before. */
    val isReplay: Boolean = false,
    val annotation: CoachAnnotation? = null,
    val isRetryable: Boolean = true,
) {
    data class Sentence(val text: String, val checks: List<CoachCheck> = emptyList())

    sealed interface State {
        /** Nothing to read yet; [label]: what the coach is doing, when the server says it. */
        data class Thinking(val label: String? = null) : State

        data object Writing : State

        /** Sentences were taken back. */
        data object Rechecking : State

        data object Complete : State

        data object Stopped : State

        data class Failed(val note: String) : State

        /** The engine's line in place of an answer. */
        data class Fallback(val fallback: CoachFallback) : State
    }

    val text: String get() = sentences.joinToString(" ") { it.text }

    val isWorking: Boolean get() = state is State.Thinking || state == State.Writing || state == State.Rechecking

    /** Can be written again. */
    val canRetry: Boolean get() = isRetryable && (state == State.Stopped || state is State.Failed || state is State.Fallback)

    /** What a screen reader says when the answer is there. */
    val spoken: String
        get() = when {
            state is State.Fallback -> state.fallback.text
            sentences.isEmpty() -> CoachText.COULD_NOT_ANSWER
            else -> text
        }

    /** Arrows and squares arrive in parts: at most four arrows, six squares and the first line. */
    fun with(more: CoachAnnotation): CoachAnswer {
        val whole = annotation ?: CoachAnnotation()
        return copy(
            annotation = whole.copy(
                arrows = (whole.arrows + more.arrows).distinctBy { it.from to it.to }.take(MOST_ARROWS),
                squares = (whole.squares + more.squares).distinct().take(MOST_SQUARES),
                line = whole.line ?: more.line,
            ),
        )
    }

    companion object {
        private const val MOST_ARROWS = 4
        private const val MOST_SQUARES = 6

        /** From what the server keeps. */
        fun of(message: CoachMessage) = CoachAnswer(
            ref = message.ref,
            ply = message.ply,
            sentences = message.sentences.filter { it.v }.map { Sentence(it.t, it.c) },
            state = when (message.status) {
                CoachMessageStatus.Complete -> State.Complete
                CoachMessageStatus.Aborted -> State.Stopped
                CoachMessageStatus.Fallback -> message.fallback?.let(State::Fallback) ?: State.Failed(CoachText.COULD_NOT_ANSWER)
                CoachMessageStatus.Streaming -> State.Thinking()
                CoachMessageStatus.Failed, CoachMessageStatus.Unknown -> State.Failed(CoachText.COULD_NOT_ANSWER)
            },
            isVerified = message.verified,
            annotation = message.annotations,
            isRetryable = message.retryable,
        )
    }
}

/** A question and its answer. */
@Immutable
internal data class CoachTurn(
    /** The question's `clientId`, or the reference of a stored message. */
    val id: String,
    val question: String? = null,
    /** To send it again under the same name. Null for a stored one. */
    val ask: CoachQuestion? = null,
    val userRef: String? = null,
    val answer: CoachAnswer? = null,
) {
    companion object {
        /** Stored messages, oldest first, as questions with their answers. */
        fun of(messages: List<CoachMessage>): List<CoachTurn> = buildList {
            for (message in messages) {
                val last = lastOrNull()
                when {
                    message.role == CoachRole.User -> add(CoachTurn(message.ref, question = message.text, userRef = message.ref))
                    last != null && last.answer == null -> set(lastIndex, last.copy(answer = CoachAnswer.of(message)))
                    else -> add(CoachTurn(message.ref, answer = CoachAnswer.of(message)))
                }
            }
        }
    }
}
