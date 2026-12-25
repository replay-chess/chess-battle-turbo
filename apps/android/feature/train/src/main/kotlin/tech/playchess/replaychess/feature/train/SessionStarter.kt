package tech.playchess.replaychess.feature.train

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.paywallReason
import javax.inject.Inject

/** What a [SessionStarter] does now. */
internal data class StarterState(
    /** What is being started, for the spinner in its button. */
    val running: NewSession? = null,
    /** The server asked to wait. */
    val pause: Pause? = null,
) {
    val isBusy: Boolean get() = running != null
}

/** Creates sessions (07 section 6). One key for each tap; the same key only for the same request that got no answer. */
internal class SessionStarter @Inject constructor(
    private val api: ApiClient,
    private val analytics: Analytics,
    private val clock: ServerClock,
) {
    private val mutable = MutableStateFlow(StarterState())
    val state: StateFlow<StarterState> = mutable.asStateFlow()

    private class Unanswered(val body: NewSession, val key: String, val at: Long)

    private var unanswered: Unanswered? = null

    /** The session, also kept on the phone so that the runner opens at once and offline. Throws [ApiException]. */
    suspend fun create(body: NewSession): TrainSession {
        mutable.update { it.copy(running = body) }
        try {
            val again = unanswered?.takeIf { it.body == body && clock.deviceMillis() - it.at < SAME_TAP_MILLIS }
            return try {
                send(body, again?.key ?: newIdempotencyKey())
            } catch (e: ApiException) {
                if (e.error.code != ApiErrorCode.IDEMPOTENCY_KEY_REUSED) throw e
                send(body, newIdempotencyKey())
            }
        } finally {
            mutable.update { it.copy(running = null) }
        }
    }

    private suspend fun send(body: NewSession, key: String): TrainSession {
        val session = try {
            api.send(TrainApi.createSession(body, key)).data
        } catch (e: ApiException) {
            unanswered = if (e.error.code == ApiErrorCode.TIMEOUT) Unanswered(body, key, clock.deviceMillis()) else null
            throw e
        }
        unanswered = null
        api.keep(TrainApi.session(session.ref), session)
        analytics.track("train_session_started", session.analytics(body.sourceKey))
        return session
    }

    /**
     * For a button on a screen: the session, or null after [say] was told what went wrong. A 429 becomes [StarterState.pause],
     * a membership that ended [onPaywall].
     */
    suspend fun start(
        body: NewSession,
        words: String = "Couldn’t start this session. Try again.",
        onPaywall: (ApiError) -> Unit = {},
        say: (String) -> Unit,
    ): TrainSession? {
        val now = state.value
        if (now.isBusy || (now.pause?.secondsLeft(clock.nowMillis()) ?: 0) > 0) return null
        return try {
            create(body).also { mutable.update { it.copy(pause = null) } }
        } catch (e: ApiException) {
            val error = e.error
            when {
                error.code == ApiErrorCode.RATE_LIMITED -> {
                    val text = if (error.reason == DAILY_LIMIT) "You’ve solved 400 puzzles today." else "Too many starts."
                    val until = clock.nowMillis() + (error.retryAfterSeconds ?: 60) * 1000L
                    mutable.update { it.copy(pause = Pause(text, until)) }
                }
                error.paywallReason != null -> onPaywall(error)
                else -> say(SessionProblem.of(error)?.message ?: TrainText.failure(error, words))
            }
            null
        }
    }

    private companion object {
        const val SAME_TAP_MILLIS = 10_000L
    }
}

private const val DAILY_LIMIT = "daily_puzzle_limit"

internal val NewSession.sourceKey: String
    get() = when (this) {
        is NewSession.Daily -> source.key
        is NewSession.Bank -> source.key
        is NewSession.Puzzles -> source.key
        is NewSession.Weakness -> source.key
        is NewSession.Openings -> source.key
        is NewSession.Practice -> "practice"
    }

/** Never refs or positions. */
internal fun TrainSession.analytics(source: String): Map<String, Any?> = mapOf(
    "kind" to kind.key,
    "source" to source,
    "theme" to theme?.key,
    "size" to targetCount,
    "items" to items.size,
    "counts_toward_cap" to countsTowardCap,
    "resumed" to (resumeIndex > 0),
    "widened" to (widened != null),
)

/** Why a session cannot be played, for a whole screen (07 section 6.4). */
internal data class SessionProblem(val title: String, val message: String, val way: Way) {
    enum class Way { Bank, Train }

    companion object {
        /** Null for a failure that is about the connection or not known here. */
        fun of(error: ApiError): SessionProblem? = when (error.code) {
            ApiErrorCode.RATE_LIMITED ->
                if (error.reason == DAILY_LIMIT) {
                    SessionProblem("That’s Today’s Puzzles", "You’ve solved 400 puzzles today. More tomorrow.", Way.Bank)
                } else {
                    val wait = waitText(error.retryAfterSeconds)
                    SessionProblem("Take a Short Break", "You’ve started a lot of sessions this hour. Try again $wait.", Way.Train)
                }
            ApiErrorCode.UPSTREAM_UNAVAILABLE ->
                if (error.detail("kind") == "disabled") {
                    SessionProblem("Puzzles Are Taking a Break", "Puzzles are taking a break. Your Mistake Bank still works.", Way.Bank)
                } else {
                    SessionProblem("Puzzles Are Unavailable", "Puzzles are unavailable right now. Your Mistake Bank still works.", Way.Bank)
                }
            ApiErrorCode.UNAVAILABLE, ApiErrorCode.MAINTENANCE ->
                SessionProblem("Training Is Unavailable", "We couldn’t start this session. Try again shortly.", Way.Train)
            ApiErrorCode.NOT_FOUND ->
                SessionProblem("This Session Is Gone", "Its position or game is no longer in your Mistake Bank.", Way.Train)
            else -> null
        }

        fun waitText(seconds: Int?): String = when {
            seconds == null || seconds <= 0 -> "shortly"
            seconds <= 60 -> "in a minute"
            else -> "in ${(seconds + 59) / 60} minutes"
        }
    }
}
