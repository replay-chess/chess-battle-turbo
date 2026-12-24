package tech.playchess.replaychess.core.realtime.user

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisFailure
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.ImportErrorCode
import tech.playchess.replaychess.core.data.model.ImportPhase
import tech.playchess.replaychess.core.data.model.LenientList
import tech.playchess.replaychess.core.data.model.ReviewBank
import tech.playchess.replaychess.core.data.model.ReviewTextStatus
import tech.playchess.replaychess.core.data.model.WeaknessStepKey
import tech.playchess.replaychess.core.realtime.wire.decode

/**
 * What the server tells every device of a member (`03` section 8.5). What a screen does with each one is in `03` section 19.1.
 * The server does not repeat them: after [UserEvents.resync] load again what depends on them.
 *
 * Times that end in `At` are ISO text here, as in the HTTP answers.
 */
sealed interface UserEvent {
    // The analysis of a game.

    /** [position]: how many games are before this one. */
    @Serializable
    data class AnalysisQueued(val gameRef: String, val position: Int = 0, val etaSec: Int = 0) : UserEvent

    /**
     * The grades of the plies [from] to [gradedPlies]. Append them when [from] is what you hold; ask for the whole review when it
     * is more; ignore them when [gradedPlies] is not more.
     *
     * @property evals from White's side, in centipawns; a mate is its sign times (30000 minus the moves)
     * @property best the best moves in UCI, `-` for none, separated by spaces
     * @property j one judgement letter for every ply
     */
    @Serializable
    data class AnalysisProgress(
        val gameRef: String,
        val from: Int,
        val gradedPlies: Int,
        val totalPlies: Int,
        val evals: List<Int> = emptyList(),
        val best: String = "",
        val j: String = "",
        val depthP50: Int = 0,
    ) : UserEvent

    /** The coach writes: step [at] of [of]. Drop it after 45 seconds without news. */
    @Serializable
    data class AnalysisWriting(val gameRef: String, val at: Int? = null, val of: Int? = null) : UserEvent

    @Serializable
    data class AnalysisDone(
        val gameRef: String,
        val analysisVersion: Int = 0,
        val accuracy: Int? = null,
        val momentsCount: Int = 0,
        val headline: String? = null,
        val coachLine: String? = null,
        val isClean: Boolean = false,
        val bankAdded: ReviewBank? = null,
        val bankDue: Int? = null,
    ) : UserEvent

    @Serializable
    data class AnalysisFailed(
        val gameRef: String,
        val gradedPlies: Int = 0,
        val totalPlies: Int = 0,
        val failedAtPly: Int = 0,
        val retryable: Boolean = false,
        val retryAt: String? = null,
        val code: AnalysisFailure = AnalysisFailure.Internal,
    ) : UserEvent

    /** Several imported games at once, at most every minute. */
    @Serializable
    data class AnalysisBatch(
        val done: Int = 0,
        val failed: Int = 0,
        val queued: Int = 0,
        val refs: List<String> = emptyList(),
        val bankAdded: Int? = null,
        val bankDue: Int? = null,
    ) : UserEvent

    /** The comparison with the legend. [status]: `ready` or `failed`. */
    @Serializable
    data class CompareReady(val gameRef: String, val status: String = "ready") : UserEvent

    @Serializable
    data class ReviewTextReady(
        val gameRef: String,
        val color: Side,
        val status: ReviewTextStatus = ReviewTextStatus.Ready,
        val promptVersion: Int = 0,
    ) : UserEvent

    /** The list of the member's games is another one. Load it at most every ten seconds. */
    @Serializable
    data class GamesChanged(val gameRef: String? = null) : UserEvent

    // Imports from Chess.com and Lichess.

    @Serializable
    data class ImportProgress(
        val runRef: String,
        val provider: AccountProvider,
        val phase: ImportPhase = ImportPhase.Unknown,
        val seen: Int = 0,
        val imported: Int = 0,
        val total: Int? = null,
        val analysed: Int = 0,
    ) : UserEvent

    @Serializable
    data class ImportFinished(
        val runRef: String,
        val provider: AccountProvider,
        val imported: Int = 0,
        val skipped: Int = 0,
        val total: Int = 0,
        val newGames: Int = 0,
        val analysisQueued: Int = 0,
        val analysed: Int = 0,
        val firstReviewGameRef: String? = null,
    ) : UserEvent

    /** [ImportErrorCode.RateLimited] is a pause until [retryAt], not a failure. */
    @Serializable
    data class ImportFailed(
        val runRef: String,
        val provider: AccountProvider,
        val code: ImportErrorCode = ImportErrorCode.Internal,
        val retryAt: String? = null,
        val imported: Int = 0,
        val total: Int? = null,
    ) : UserEvent

    // The account.

    /** The new token for the socket is on its way already. [cause]: such as `payment_failed` or `pause_end`. */
    @Serializable
    data class EntitlementChanged(
        val entitlement: Entitlement,
        val subscriptionUpdatedAt: String? = null,
        val paymentFailed: Boolean = false,
        val cause: String? = null,
    ) : UserEvent

    /** Load the settings again when the version you hold is lower. */
    @Serializable
    data class PreferencesUpdated(val version: Int) : UserEvent

    /** [fields]: such as `displayName`, `avatar` or `username`. */
    @Serializable
    data class ProfileUpdated(
        val fields: LenientList<String> = emptyList(),
        @SerialName("private") val isPrivate: Boolean? = null,
    ) : UserEvent

    @Serializable
    data class BlocksChanged(val username: String, val blocked: Boolean) : UserEvent

    @Serializable
    data class ExportReady(val jobRef: String, val expiresAt: String) : UserEvent

    @Serializable
    data class MilestoneAwarded(val kind: String, val key: String, val title: String, val detail: String? = null) : UserEvent

    // Training.

    /** [bankDue]: the number on Home, not above the daily limit. [dueRaw]: all that are due. */
    @Serializable
    data class BankDueChanged(val bankDue: Int, val dueRaw: Int = 0, val total: Int = 0, val nextAt: String? = null) : UserEvent

    @Serializable
    data class MistakesAdded(
        val games: Int = 0,
        val added: Int = 0,
        val cardsAdded: Int = 0,
        val total: Int = 0,
        val bankDue: Int,
    ) : UserEvent

    @Serializable
    data class WeaknessProgressed(
        val pct: Int,
        val step: WeaknessStepKey = WeaknessStepKey.Unknown,
        val etaSec: Int? = null,
        val stalled: Boolean = false,
        val analysed: Int = 0,
        val target: Int = 1,
        val importDone: Int? = null,
        val importTotal: Int? = null,
    ) : UserEvent

    /** [status]: `ready`, `insufficient` or `failed`. [bumped]: show the dot on the Train tab. */
    @Serializable
    data class WeaknessReady(
        val snapshotKey: String,
        val status: String = "ready",
        val version: Int = 0,
        val bumped: Boolean = false,
        val topLabel: String? = null,
    ) : UserEvent

    // Friend challenges. [UserEvents.toasts] tells the member about them.

    @Serializable
    data class Name(val displayName: String = "")

    @Serializable
    data class ChallengeAccepted(val code: String, val gameRef: String, val by: Name = Name()) : UserEvent

    /** The link still works for somebody else. */
    @Serializable
    data class ChallengeDeclined(val code: String, val by: Name = Name()) : UserEvent

    /** An opponent wants to play again. [tc]: such as `3+2`. */
    @Serializable
    data class ChallengeInvited(val code: String, val from: Name = Name(), val tc: String = "") : UserEvent

    companion object {
        private val readers: Map<String, DeserializationStrategy<UserEvent>> = mapOf(
            "analysis:queued" to AnalysisQueued.serializer(),
            "analysis:progress" to AnalysisProgress.serializer(),
            "analysis:writing" to AnalysisWriting.serializer(),
            "analysis:done" to AnalysisDone.serializer(),
            "analysis:failed" to AnalysisFailed.serializer(),
            "analysis:batch" to AnalysisBatch.serializer(),
            "compare:ready" to CompareReady.serializer(),
            "review:text_ready" to ReviewTextReady.serializer(),
            "games:changed" to GamesChanged.serializer(),
            "import:progress" to ImportProgress.serializer(),
            "import:finished" to ImportFinished.serializer(),
            "import:failed" to ImportFailed.serializer(),
            "entitlement:changed" to EntitlementChanged.serializer(),
            "prefs:updated" to PreferencesUpdated.serializer(),
            "profile:updated" to ProfileUpdated.serializer(),
            "blocks:changed" to BlocksChanged.serializer(),
            "export:ready" to ExportReady.serializer(),
            "milestone:awarded" to MilestoneAwarded.serializer(),
            "bank:due_changed" to BankDueChanged.serializer(),
            "mistakes:added" to MistakesAdded.serializer(),
            "weakness:progress" to WeaknessProgressed.serializer(),
            "weakness:ready" to WeaknessReady.serializer(),
            "challenge:accepted" to ChallengeAccepted.serializer(),
            "challenge:declined" to ChallengeDeclined.serializer(),
            "challenge:invited" to ChallengeInvited.serializer(),
        )

        internal val names: Set<String> get() = readers.keys

        internal fun decode(name: String, payload: JsonObject): UserEvent? = readers[name]?.let(payload::decode)
    }
}
