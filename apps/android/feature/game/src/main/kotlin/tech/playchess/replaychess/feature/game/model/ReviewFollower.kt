package tech.playchess.replaychess.feature.game.model

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.isWorking
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus

/** Follows the analysis of one finished game: the socket tells about progress, and reads fill in what it missed. */
internal class ReviewFollower(
    private val ref: String,
    private val api: ApiClient,
    private val realtime: Realtime,
    /** Milliseconds of any steady clock. */
    private val now: () -> Long,
) {
    var facts: ReviewFacts? by mutableStateOf(null)
        private set

    private var lastNews = 0L

    /** The first word on it: the report of a live game, or the answer to the end of a bot game. */
    fun seed(first: ReviewFacts) {
        val known = facts
        if (known == null || known.isNone) {
            facts = first.copy(comparison = first.comparison ?: known?.comparison)
        } else if (known.comparison == null) {
            facts = known.copy(comparison = first.comparison)
        }
    }

    /**
     * Until the review is ready and its text is written, or the caller is cancelled. [isExpected]: the game is long enough and
     * has just ended, so an analysis comes.
     */
    suspend fun follow(isExpected: Boolean): Unit = coroutineScope {
        val hold = realtime.hold(RealtimeHold.Review)
        val news = launch {
            EVENTS.map { name -> realtime.events(name).map { name to it } }.merge().collect { (name, payload) -> heard(name, payload) }
        }
        try {
            load()
            var tries = 0
            while (isWaiting(isExpected)) {
                delay(WAITS.getOrElse(tries++) { LONGEST_WAIT })
                // While the socket brings news, reads are not needed.
                val isFed = realtime.status.value == RealtimeStatus.Live && facts?.status?.isWorking == true && now() - lastNews < NEWS_LAST
                if (!isFed) load()
            }
            for (wait in TEXT_WAITS) {
                if (facts?.waitsForText != true) break
                delay(wait)
                load()
            }
        } finally {
            news.cancel()
            hold.close()
        }
    }

    private fun isWaiting(isExpected: Boolean): Boolean {
        val known = facts ?: return true
        return known.status.isWorking || (known.status == AnalysisStatus.Failed && known.isRetryable) || (known.isNone && isExpected)
    }

    private suspend fun load() {
        val answer = try {
            api.send(ReviewApi.status(ref)).data
        } catch (_: ApiException) {
            return
        }
        val fresh = ReviewFacts.of(answer)
        val known = facts
        // An answer from before the end was saved knows less than what the card already shows.
        if (fresh.isNone && known != null && !known.isNone) return
        facts = fresh.copy(comparison = fresh.comparison ?: known?.comparison)
    }

    private suspend fun heard(name: String, payload: JsonObject) {
        if (payload["gameRef"].text != ref) return
        lastNews = now()
        val graded = (payload["gradedPlies"] as? JsonPrimitive)?.intOrNull
        val total = (payload["totalPlies"] as? JsonPrimitive)?.intOrNull
        if (name != PROGRESS || graded == null || total == null || facts?.status == AnalysisStatus.Done) return load()
        facts = (facts ?: ReviewFacts(AnalysisStatus.Running)).copy(status = AnalysisStatus.Running, gradedPlies = graded, totalPlies = total)
    }

    private val JsonElement?.text: String? get() = (this as? JsonPrimitive)?.contentOrNull

    private companion object {
        const val PROGRESS = "analysis:progress"
        val EVENTS = listOf("analysis:queued", PROGRESS, "analysis:done", "analysis:failed", "review:text_ready")
        val WAITS = listOf(2_000L, 4_000L, 8_000L)
        const val LONGEST_WAIT = 15_000L
        const val NEWS_LAST = 20_000L
        val TEXT_WAITS = listOf(8_000L, 12_000L)
    }
}
