package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.Serializable

/** `GET /api/accounts`. */
@Serializable
data class LinkedAccounts(val items: LenientList<LinkedAccount> = emptyList())

@Serializable
data class LinkedAccount(
    val provider: AccountProvider = AccountProvider.Unknown,
    val username: String,
    val displayName: String? = null,
    val avatarUrl: String? = null,
    val title: String? = null,
    val ratings: AccountRatings = AccountRatings(),
    val headline: AccountHeadline? = null,
    val totalRatedGames: Int? = null,
    /** Proved by signing in; a Chess.com name is only typed. */
    val verified: Boolean = false,
    val status: AccountStatus = AccountStatus.Unknown,
    val autoImport: Boolean = false,
    val lastSyncAt: String? = null,
    val lastSyncOkAt: String? = null,
    val nextAllowedSyncAt: String? = null,
    val nextAutoSyncAt: String? = null,
    val importedCount: Int = 0,
    val skippedCount: Int = 0,
    val lastError: ImportError? = null,
    val run: ImportRun? = null,
)

@Serializable
data class AccountRatings(
    val bullet: AccountRating? = null,
    val blitz: AccountRating? = null,
    val rapid: AccountRating? = null,
    val classical: AccountRating? = null,
    val daily: AccountRating? = null,
)

@Serializable
data class AccountRating(val rating: Int, val best: Int? = null, val games: Int = 0)

@Serializable
data class AccountHeadline(val timeClass: TimeClass = TimeClass.Unknown, val rating: Int)

@Serializable(with = ImportErrorCode.Codec::class)
enum class ImportErrorCode(override val key: String) : WireKey {
    NotFound("not_found"),
    Closed("closed"),
    Upstream("upstream"),
    Timeout("timeout"),
    RateLimited("rate_limited"),
    Internal("internal"),
    ;

    internal object Codec : WireEnumSerializer<ImportErrorCode>("ImportErrorCode", entries, Internal)
}

@Serializable
data class ImportError(val code: ImportErrorCode = ImportErrorCode.Internal, val at: String = "", val retryAt: String? = null)

@Serializable(with = ImportPhase.Codec::class)
enum class ImportPhase(override val key: String) : WireKey {
    Reading("reading"),
    Saving("saving"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ImportPhase>("ImportPhase", entries, Unknown)
}

/** One import of games. */
@Serializable
data class ImportRun(
    val ref: String,
    val provider: AccountProvider = AccountProvider.Unknown,
    /** `initial`, `manual`, `daily` or `retry`. */
    val trigger: String = "initial",
    val status: ImportStatus = ImportStatus.Unknown,
    val phase: ImportPhase? = null,
    val seen: Int = 0,
    val total: Int? = null,
    val imported: Int = 0,
    val skipped: Int = 0,
    val analysisQueued: Int = 0,
    val analysed: Int = 0,
    val error: ImportError? = null,
    val startedAt: String? = null,
    val finishedAt: String? = null,
    val updatedAt: String = "",
)

@Serializable(with = LookupStatus.Codec::class)
enum class LookupStatus(override val key: String) : WireKey {
    Found("found"),
    Private("private"),
    NoGames("no_games"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<LookupStatus>("LookupStatus", entries, Unknown)
}

/** `POST /api/accounts/chesscom/lookup`. */
@Serializable
data class AccountLookup(
    val status: LookupStatus = LookupStatus.Unknown,
    val profile: LookupProfile,
    val ratings: AccountRatings = AccountRatings(),
    val headline: AccountHeadline? = null,
    val totalRatedGames: Int = 0,
)

@Serializable
data class LookupProfile(
    val username: String,
    val displayUsername: String = "",
    val name: String? = null,
    val avatarUrl: String? = null,
    val countryCode: String? = null,
    val joinedAt: String? = null,
    val title: String? = null,
)

/** `GET /api/accounts/{provider}/preview`. [recent] null: the provider did not answer in time. */
@Serializable
data class AccountPreview(
    val provider: AccountProvider = AccountProvider.Unknown,
    val account: AccountLookup,
    val recent: LenientList<ProviderGame>? = null,
    val linked: Boolean = false,
)

@Serializable
data class ProviderGame(
    val result: GameResult = GameResult.Unknown,
    val opponentName: String = "",
    val opponentRating: Int? = null,
    val openingName: String? = null,
    val timeClass: TimeClass = TimeClass.Unknown,
    val endedAt: String = "",
)

@Serializable
data class LookupRequest(val username: String)

/** Where the account is linked. */
@Serializable(with = LinkContext.Codec::class)
enum class LinkContext(override val key: String) : WireKey {
    Onboarding("onboarding"),
    Settings("settings"),
    ;

    internal object Codec : WireEnumSerializer<LinkContext>("LinkContext", entries, Settings)
}

@Serializable
data class LinkChessComRequest(val username: String, val context: LinkContext)

/** Body of `POST /api/accounts/lichess/exchange`. [redirectUri] is the one the browser was started with. */
@Serializable
data class LichessExchange(val code: String, val codeVerifier: String, val redirectUri: String, val context: LinkContext)

@Serializable
data class LinkedAnswer(val account: LinkedAccount, val run: ImportRun? = null, val onboarding: OnboardingView? = null)

@Serializable
data class StartedImport(val run: ImportRun)

@Serializable
data class AccountChange(val autoImport: Boolean, val timeZone: String? = null)

/** [purge]: how many games were deleted, when that was asked for. */
@Serializable
data class UnlinkedAccount(val removed: Boolean = true, val purge: PurgedGames? = null)

@Serializable
data class PurgedGames(val games: Int = 0)

/** `GET /api/import/status`. */
@Serializable
data class ImportOverview(val runs: LenientList<ImportRun> = emptyList(), val firstReview: FirstReview? = null)

@Serializable
data class FirstReview(
    val gameRef: String,
    val analysisStatus: AnalysisStatus = AnalysisStatus.Unknown,
    val momentsCount: Int? = null,
)
