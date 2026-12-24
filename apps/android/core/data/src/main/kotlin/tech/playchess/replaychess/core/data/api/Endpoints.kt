package tech.playchess.replaychess.core.data.api

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.serializer
import tech.playchess.replaychess.core.data.model.*
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankView
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.route.WebAddress

// Every call of the API the app makes, by area: `api.send(TrainApi.today())`. The functions only describe the call.
// Paths, bodies and answers are checked against docs/api/openapi.json by EndpointContractTest.
//
// Left out on purpose: admin, internal, cron, webhook and dev routes; what only a browser needs (session/clear,
// email/unsubscribe, web push, the Lichess redirects, legacy/pickers); and the web shop (checkout, activation, portal, payment
// method, plan switch), because a membership is bought in the store (rulings R11 and R29).

/** The service itself. */
object SystemApi {
    /** At launch, on foreground when older than 5 minutes, and after any 503 `maintenance`. */
    fun info(): ApiRequest<SystemInfo> = apiGet("/api/system/notice", auth = ApiAuth.None)

    /** Can the server be reached? */
    fun health(): ApiRequest<Health> = apiGet("/api/health", auth = ApiAuth.None)

    /** For the socket's handshake. */
    fun socketToken(): ApiRequest<SocketToken> = apiGet("/api/socket-token")

    /** What a web path shows; null when the server does not know the path. */
    fun returnTarget(path: String): ApiRequest<ReturnTarget?> =
        apiGet("/api/return-target", params("path" to path), ApiAuth.None)
}

/** The signed-in person. */
object MeApi {
    fun me(): ApiRequest<MeData> = apiGet<MeData>("/api/me").copy(keep = true)

    fun saveOnboarding(change: OnboardingChange): ApiRequest<OnboardingSaved> = apiPatch("/api/me/onboarding", change)

    fun home(): ApiRequest<HomeData> = apiGet<HomeData>("/api/home").copy(keep = true)

    fun badges(): ApiRequest<Badges> = apiGet("/api/me/badges")

    /** Use `PreferencesStore`, which keeps changes while there is no network. */
    fun preferences(): ApiRequest<PreferencesData> = apiGet("/api/me/preferences")

    /** [patch]: only the changed leaves of `Preferences`. */
    fun savePreferences(patch: JsonObject, baseVersion: Int): ApiRequest<PreferencesData> = apiPatch(
        "/api/me/preferences",
        buildJsonObject {
            put("patch", patch)
            put("baseVersion", baseVersion)
        },
    )

    fun consent(): ApiRequest<ConsentAnswer> = apiGet("/api/consent", auth = ApiAuth.Optional)

    fun saveConsent(choice: ConsentRequest): ApiRequest<ConsentAnswer> = apiPut("/api/consent", choice, ApiAuth.Optional)
}

/** Linked Chess.com and Lichess accounts, and their imports. */
object LinkedAccountsApi {
    fun list(): ApiRequest<LinkedAccounts> = apiGet("/api/accounts")

    fun lookupChessCom(username: String): ApiRequest<AccountLookup> =
        apiPost("/api/accounts/chesscom/lookup", LookupRequest(username))

    /** [username] is needed for Chess.com; Lichess uses the linked account. */
    fun preview(provider: AccountProvider, username: String? = null): ApiRequest<AccountPreview> =
        apiGet(WebAddress.of("api", "accounts", provider.key, "preview"), params("username" to username))

    fun linkChessCom(username: String, context: LinkContext, key: String): ApiRequest<LinkedAnswer> =
        apiPost("/api/accounts/chesscom", LinkChessComRequest(username, context), key)

    fun linkLichess(exchange: LichessExchange, key: String): ApiRequest<LinkedAnswer> =
        apiPost("/api/accounts/lichess/exchange", exchange, key)

    fun sync(provider: AccountProvider): ApiRequest<StartedImport> =
        apiPost(WebAddress.of("api", "accounts", provider.key, "sync"), EMPTY)

    fun change(provider: AccountProvider, change: AccountChange): ApiRequest<LinkedAccount> =
        apiPatch(WebAddress.of("api", "accounts", provider.key), change)

    fun unlink(provider: AccountProvider, deleteGames: Boolean): ApiRequest<UnlinkedAccount> =
        apiDelete<UnlinkedAccount>(WebAddress.of("api", "accounts", provider.key))
            .copy(query = params("deleteGames" to if (deleteGames) "1" else "0"))

    fun imports(): ApiRequest<ImportOverview> = apiGet("/api/import/status")

    fun retryImport(ref: String): ApiRequest<StartedImport> = apiPost(WebAddress.of("api", "import", ref, "retry"), EMPTY)
}

/** Playing: bot games, invitations, shared positions, practice. */
object PlayApi {
    fun hub(): ApiRequest<PlayHub> = apiGet<PlayHub>("/api/play/hub").copy(keep = true)

    /** The unfinished practice game of a legend position. */
    fun legendResume(slug: String): ApiRequest<LegendResume> = apiGet(WebAddress.of("api", "play", "legend", slug, "resume"))

    fun createGame(game: NewGame, key: String): ApiRequest<NewGameAnswer> =
        apiPost<JsonObject, NewGameAnswer>("/api/games", RcJsonWithNulls.encodeToJsonElement(NewGame.serializer(), game) as JsonObject, key)

    fun game(ref: String): ApiRequest<GameDetail> = apiGet(WebAddress.of("api", "games", ref))

    /** Safe to send again: the server takes each `rev` once. 409 `rev_gap`: read the game again. */
    fun checkpoint(ref: String, state: GameCheckpoint): ApiRequest<Unit> =
        apiPost(WebAddress.of("api", "games", ref, "checkpoint"), state)

    /** Safe to send again. */
    fun complete(ref: String, end: GameCompletion): ApiRequest<CompletedGame> =
        apiPost(WebAddress.of("api", "games", ref, "complete"), end)

    fun gamePgn(ref: String): ApiRequest<String> = apiText(WebAddress.of("api", "games", ref, "pgn"))

    fun createChallenge(challenge: NewChallenge, key: String): ApiRequest<CreatedChallenge> =
        apiPost("/api/challenges", challenge, key)

    /** Upper-case codes. */
    fun challenge(code: String): ApiRequest<Challenge> = apiGet(WebAddress.of("api", "challenges", code), auth = ApiAuth.None)

    fun acceptChallenge(code: String): ApiRequest<AcceptedChallenge> = apiPostNothing(WebAddress.of("api", "challenges", code, "accept"))

    fun declineChallenge(code: String): ApiRequest<Unit> = apiPostNothing(WebAddress.of("api", "challenges", code, "decline"))

    fun cancelChallenge(code: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "challenges", code))

    fun sharePosition(position: NewSharedPosition, key: String): ApiRequest<CreatedLink> =
        apiPost("/api/shared-positions", position, key)

    /** Lower-case codes. */
    fun sharedPosition(code: String): ApiRequest<SharedPosition> =
        apiGet(WebAddress.of("api", "shared-positions", code), auth = ApiAuth.None)

    fun unsharePosition(code: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "shared-positions", code))

    fun practiceFromGame(gameRef: String, ply: Int): ApiRequest<PracticeContext> =
        apiGet("/api/practice/context", params("game" to gameRef, "ply" to ply))

    fun practiceFromPosition(positionRef: String): ApiRequest<PracticeContext> =
        apiGet("/api/practice/context", params("position" to positionRef))

    fun practiceFromFen(fen: String): ApiRequest<PracticeContext> = apiGet("/api/practice/context", params("fen" to fen))
}

/** What to show of the archive. Empty sets show everything. */
data class GamesFilter(
    /** Two letters or more. */
    val search: String? = null,
    val results: Set<GameResult> = emptySet(),
    val timeClasses: Set<TimeClass> = emptySet(),
    val sources: Set<GameOrigin> = emptySet(),
    /** Only games with moments to look at. */
    val withMoments: Boolean = false,
    /** Only games against a legend. */
    val againstLegend: Boolean = false,
    /** Slug of a tournament. */
    val tournament: String? = null,
) {
    internal fun params(): Array<Pair<String, Any?>> = arrayOf(
        "q" to search?.trim()?.takeIf(String::isNotEmpty),
        "result" to results.csv(),
        "tc" to timeClasses.csv(),
        "src" to sources.csv(),
        "moments" to "1".takeIf { withMoments },
        "legend" to "1".takeIf { againstLegend },
        "tournament" to tournament,
    )
}

/** The archive of the member's own games. */
object GamesApi {
    const val PAGE = 30

    /** `ApiResponse.metaAs<GamesMeta>()` holds the counts. [select]: also look up this game, whatever page it is on. */
    fun mine(filter: GamesFilter = GamesFilter(), cursor: String? = null, select: String? = null, limit: Int = PAGE):
        ApiRequest<List<GameRow>> =
        apiRows("/api/me/games", params(*filter.params(), "cursor" to cursor, "limit" to limit, "sel" to select))

    /** Up to 50 games. */
    fun reviewBatch(refs: List<String>, key: String): ApiRequest<ReviewBatch> =
        apiPost("/api/me/games/review-batch", ReviewBatchRequest(refs), key)

    fun pgnOf(refs: List<String>): ApiRequest<String> =
        apiText("/api/me/games/export.pgn", params("refs" to refs.joinToString(","))).copy(timeoutMillis = LONG_TIMEOUT_MILLIS)

    fun pgnOfAll(): ApiRequest<String> =
        apiText("/api/me/games/export.pgn", params("all" to "1")).copy(timeoutMillis = LONG_TIMEOUT_MILLIS)
}

/** Reviews, the comparison with a legend, and public links to a review. */
object ReviewApi {
    fun review(ref: String): ApiRequest<Review> = apiGet(at(ref))

    /** The poll while the socket is down. */
    fun status(ref: String): ApiRequest<ReviewStatus> = apiGet(at(ref, "status"))

    fun analyse(ref: String, reason: AnalyseReason = AnalyseReason.Opened): ApiRequest<AnalyseAnswer> =
        apiPost(at(ref, "analyse"), AnalyseRequest(reason))

    fun retry(ref: String): ApiRequest<RetriedAnalysis> = apiPost(at(ref, "retry"), EMPTY)

    fun saveProgress(ref: String, progress: ProgressUpdate): ApiRequest<Unit> = apiPatch(at(ref, "progress"), progress)

    /** Keeps a key moment in or out of the Mistake Bank. */
    fun keepMoment(ref: String, ply: Int, inBank: Boolean): ApiRequest<MomentBankAnswer> =
        apiPatch(at(ref, "moments", ply.toString()), MomentBankRequest(inBank))

    /** The walkthrough is finished. */
    fun finish(ref: String): ApiRequest<CompletedReview> = apiPost(at(ref, "complete"), EMPTY)

    /** What the end screen shows. */
    fun complete(ref: String): ApiRequest<ReviewComplete> = apiGet(at(ref, "complete"))

    fun pgn(ref: String): ApiRequest<String> = apiText(at(ref, "pgn"))

    /** [withExplanation] adds the spoken lesson, which is large. */
    fun legend(ref: String, withExplanation: Boolean = false): ApiRequest<LegendComparison> =
        apiGet(at(ref, "legend"), params("include" to "explanation".takeIf { withExplanation }))

    fun computeLegend(ref: String): ApiRequest<ComputeAnswer> = apiPost(at(ref, "legend", "compute"), EMPTY)

    /** Makes the public link, or gives the one that exists. */
    fun share(ref: String, share: ShareRequest = ShareRequest(), key: String? = null): ApiRequest<ShareLink> =
        apiPost(at(ref, "share"), share, key)

    fun shared(code: String): ApiRequest<SharedReviewLink> = apiGet(WebAddress.of("api", "share", code), auth = ApiAuth.None)

    fun showUsername(code: String, show: Boolean): ApiRequest<ShareLink> =
        apiPatch(WebAddress.of("api", "share", code), ShareUpdate(show))

    fun unshare(code: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "share", code))

    private fun at(ref: String, vararg rest: String) = WebAddress.of("api", "review", ref, *rest)
}

/** Training. Attempts go through the `Outbox`, not through here. */
object TrainApi {
    fun today(): ApiRequest<TrainToday> = apiGet<TrainToday>("/api/train/today").copy(keep = true)

    /** The first page, with counts and filters. */
    fun bank(view: BankView = BankView.All, filter: BankFilter = BankFilter()): ApiRequest<BankPage> =
        apiGet<BankPage>("/api/train/bank", bankParams(view, filter)).copy(keep = true)

    /** A later page: the same [view] and [filter] as the first one. */
    fun bankNext(cursor: String, view: BankView = BankView.All, filter: BankFilter = BankFilter()): ApiRequest<BankRows> =
        apiGet("/api/train/bank", bankParams(view, filter) + ("cursor" to cursor))

    fun themes(): ApiRequest<ThemeList> = apiGet<ThemeList>("/api/train/themes").copy(keep = true)

    fun createSession(session: NewSession, key: String): ApiRequest<TrainSession> = apiPost("/api/train/sessions", session, key)

    fun session(ref: String): ApiRequest<TrainSession> =
        apiGet<TrainSession>(WebAddress.of("api", "train", "sessions", ref), params("include" to "items")).copy(keep = true)

    fun summary(ref: String): ApiRequest<SessionSummary> =
        apiGet(WebAddress.of("api", "train", "sessions", ref), params("include" to "summary"))

    /** More puzzles after the last item [after]. */
    fun extend(ref: String, after: String): ApiRequest<ExtendedSession> =
        apiPost(WebAddress.of("api", "train", "sessions", ref, "extend"), ExtendRequest(after))

    fun end(ref: String, reason: EndReason): ApiRequest<SessionSummary> =
        apiPost(WebAddress.of("api", "train", "sessions", ref, "end"), EndRequest(reason))

    /** Only for the outbox. */
    internal fun attempts(attempts: List<JsonObject>): ApiRequest<AttemptResults> =
        apiPost("/api/train/attempts", mapOf("attempts" to attempts))

    fun skip(cardRef: String, sessionRef: String?): ApiRequest<SkippedCard> = apiPost<JsonObject, SkippedCard>(
        WebAddress.of("api", "train", "cards", cardRef, "skip"),
        RcJsonWithNulls.encodeToJsonElement(SkipRequest.serializer(), SkipRequest(sessionRef)) as JsonObject,
    )

    fun removeCard(cardRef: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "train", "cards", cardRef))

    fun prefs(): ApiRequest<TrainPrefs> = apiGet("/api/train/prefs")

    fun savePrefs(change: TrainPrefsChange): ApiRequest<TrainPrefs> = apiPatch("/api/train/prefs", change)

    fun weakness(): ApiRequest<Weakness> = apiGet("/api/train/weakness")

    fun recomputeWeakness(scope: RecomputeRequest = RecomputeRequest()): ApiRequest<RecomputeAnswer> =
        apiPost("/api/train/weakness/recompute", scope)

    fun weaknessSeen(version: Int): ApiRequest<Unit> = apiPost("/api/train/weakness/seen", SeenRequest(version))

    private fun bankParams(view: BankView, filter: BankFilter) =
        params("view" to view.key, "theme" to filter.theme, "phase" to filter.phase?.key, "source" to filter.source?.key)
}

/** The coach. `CoachStream` asks a question and reads the answer. */
object CoachApi {
    /**
     * `plyView` shows the position at [ply]; without a [ply] the server picks the first key moment, the best decision or the
     * last move. [explain]: with the offer to explain that move.
     */
    fun gameContext(gameRef: String, ply: Int? = null, explain: Boolean = false): ApiRequest<CoachContext> = apiGet(
        "/api/coach/context",
        params("gameRef" to gameRef, "ply" to ply, "view" to "1".takeIf { ply == null }, "explain" to "1".takeIf { explain }),
    )

    fun generalContext(): ApiRequest<CoachContext> = apiGet("/api/coach/context", params("scope" to CoachScope.General.key))

    fun suggestions(): ApiRequest<CoachSuggestions> =
        apiGet("/api/coach/suggestions", params("scope" to CoachScope.General.key))

    /** Older messages. */
    fun messages(threadRef: String, before: String, limit: Int = 20): ApiRequest<CoachMessages> =
        apiGet(WebAddress.of("api", "coach", "threads", threadRef, "messages"), params("before" to before, "limit" to limit))

    /** What the server kept of an answer, after a lost connection. */
    fun message(ref: String): ApiRequest<CoachMessage> = apiGet(WebAddress.of("api", "coach", "messages", ref))

    fun hint(question: HintQuestion): ApiRequest<CoachHint> = apiPost("/api/coach/hint", question)

    fun rate(ref: String, feedback: CoachFeedback): ApiRequest<Unit> =
        apiPost(WebAddress.of("api", "coach", "messages", ref, "feedback"), feedback)

    /** [ref]: the message, or the `clientId` of the question while no message is known. */
    fun stop(ref: String): ApiRequest<Unit> = apiPostNothing(WebAddress.of("api", "coach", "messages", ref, "stop"))

    internal fun ask(question: CoachQuestion): ApiRequest<Unit> = apiPost("/api/coach/messages", question)

    internal fun retry(ref: String): ApiRequest<Unit> = apiPost(WebAddress.of("api", "coach", "messages", ref, "retry"), EMPTY)
}

/** Lessons and opening drills of the member. Lesson events and drill results go through the `Outbox`. */
object LearnApi {
    fun lesson(slug: String): ApiRequest<LessonDetail> =
        apiGet<LessonDetail>(WebAddress.of("api", "learn", "lessons", slug)).copy(keep = true)

    fun progress(): ApiRequest<LessonProgressSummary> =
        apiGet<LessonProgressSummary>("/api/learn/progress", params("scope" to "all")).copy(keep = true)

    fun progressOf(legendSlug: String): ApiRequest<LessonProgressSummary> =
        apiGet("/api/learn/progress", params("legend" to legendSlug))

    /** Only for the outbox. */
    internal fun saveEvents(slug: String, events: JsonObject): ApiRequest<LessonSaved> =
        apiPost(WebAddress.of("api", "learn", "lessons", slug, "progress"), events)

    /** Only for the outbox. */
    internal fun saveDrill(slug: String, result: JsonObject): ApiRequest<DrillSaved> =
        apiPost(WebAddress.of("api", "learn", "openings", slug, "drill"), result)
}

/** The public catalogue. [version] is `MeData.catalogVersion`: with it an answer never changes. */
object CatalogApi {
    fun legends(version: String? = null): ApiRequest<List<LegendCard>> =
        apiRows("/api/legends", params("v" to version), ApiAuth.None)

    fun legend(slug: String, version: String? = null): ApiRequest<LegendDetail> =
        public(WebAddress.of("api", "catalog", "legends", slug), params("v" to version))

    fun lessons(version: String? = null): ApiRequest<LessonsData> = public("/api/catalog/lessons", params("v" to version))

    /** [search]: a name, an ECO code or moves. [family]: `a` to `e`. */
    fun openings(search: String? = null, family: String? = null, cursor: String? = null, version: String? = null):
        ApiRequest<List<OpeningCard>> =
        apiRows("/api/openings", params("q" to search, "family" to family, "cursor" to cursor, "v" to version), ApiAuth.None)

    fun opening(slug: String, version: String? = null): ApiRequest<OpeningDetail> =
        public(WebAddress.of("api", "openings", slug), params("v" to version))

    /** Every main line of one ECO letter. */
    fun openingIndex(family: String, version: String? = null): ApiRequest<OpeningIndex> =
        public("/api/openings/index", params("family" to family, "v" to version))

    /** [collection]: `legend-practice` or `featured`. `ApiResponse.metaAs<PositionsMeta>()` holds the themes. */
    fun positions(
        collection: String,
        theme: String? = null,
        search: String? = null,
        cursor: String? = null,
        limit: Int = 20,
        version: String? = null,
    ): ApiRequest<List<PositionCard>> = apiRows(
        "/api/positions",
        params("collection" to collection, "theme" to theme, "q" to search, "cursor" to cursor, "limit" to limit, "v" to version),
        ApiAuth.None,
    )

    fun position(slug: String, version: String? = null): ApiRequest<PositionDetail> =
        public(WebAddress.of("api", "positions", slug), params("v" to version))

    private inline fun <reified T> public(path: String, query: List<Pair<String, String>>): ApiRequest<T> =
        apiGet(path, query, ApiAuth.None)
}

/** [code][tournament]: the invite code. The server shows a tournament that is not public only with it, or to its players. */
object TournamentsApi {
    fun list(tab: TournamentListTab, cursor: String? = null, limit: Int = 20): ApiRequest<TournamentList> =
        apiGet("/api/tournaments", params("tab" to tab.key, "cursor" to cursor, "limit" to limit), ApiAuth.None)

    fun mine(): ApiRequest<MyTournaments> = apiGet("/api/me/tournaments")

    fun tournament(slug: String, code: String? = null): ApiRequest<TournamentSnapshot> =
        apiGet(at(slug), params("c" to code), ApiAuth.None)

    fun participants(slug: String, search: String? = null, cursor: String? = null, limit: Int = 50, code: String? = null):
        ApiRequest<List<Participant>> =
        apiRows(at(slug, "participants"), params("q" to search, "cursor" to cursor, "limit" to limit, "c" to code), ApiAuth.None)

    /** [afterRank]: the last rank of the page before. [minVersion]: at least this `standingsVersion`. */
    fun standings(slug: String, afterRank: Int? = null, limit: Int = 50, minVersion: Int? = null, code: String? = null):
        ApiRequest<Standings> = apiGet(
        at(slug, "standings"),
        params("after" to afterRank, "limit" to limit, "minVersion" to minVersion, "c" to code),
        ApiAuth.None,
    )

    fun myState(slug: String): ApiRequest<MyTournament> = apiGet(at(slug, "me"))

    /** [inviteCode]: for a tournament that is not public. */
    fun join(slug: String, inviteCode: String? = null): ApiRequest<JoinedTournament> =
        apiPost(at(slug, "participants"), JoinRequest(inviteCode))

    fun leave(slug: String): ApiRequest<Unit> = apiDelete(at(slug, "participants", "me"))

    /** The host starts it before its time. */
    fun start(slug: String): ApiRequest<StartedTournament> = apiPost(at(slug, "start"), EMPTY)

    fun end(slug: String): ApiRequest<EndedTournament> = apiPost(at(slug, "end"), EMPTY)

    fun results(slug: String, code: String? = null): ApiRequest<TournamentResults> =
        apiGet(at(slug, "results"), params("c" to code), ApiAuth.None)

    fun myResults(slug: String): ApiRequest<MyResults> = apiGet(at(slug, "results", "me"))

    /** [inviter]: the `i` of the link. */
    fun invite(code: String, inviter: String? = null): ApiRequest<TournamentInvite> =
        apiGet(WebAddress.of("api", "tournament-invites", code), params("i" to inviter), ApiAuth.None)

    private fun at(slug: String, vararg rest: String) = WebAddress.of("api", "tournaments", slug, *rest)
}

/** Other players, and blocks. Write a username without "@". */
object PlayersApi {
    fun search(query: String, limit: Int = 5): ApiRequest<PlayerSearch> =
        apiGet("/api/me/players/search", params("q" to query, "limit" to limit))

    /** Follows a renamed player to the new name. */
    fun profile(username: String): ApiRequest<PlayerProfile> = apiGet(at(username), auth = ApiAuth.None)

    fun viewer(username: String): ApiRequest<PlayerViewer> = apiGet(at(username, "me"))

    fun ratingHistory(username: String, pool: TimeClass? = null): ApiRequest<RatingHistory> =
        apiGet(at(username, "rating-history"), params("pool" to pool?.key), ApiAuth.None)

    fun stats(username: String, pool: TimeClass? = null): ApiRequest<PlayerStats> =
        apiGet(at(username, "stats"), params("pool" to pool?.key), ApiAuth.None)

    fun milestones(username: String): ApiRequest<Milestones> = apiGet(at(username, "milestones"), auth = ApiAuth.None)

    fun games(
        username: String,
        result: GameResult? = null,
        sources: Set<GameOrigin> = emptySet(),
        againstLegend: Boolean = false,
        search: String? = null,
        pool: TimeClass? = null,
        cursor: String? = null,
        limit: Int = GamesApi.PAGE,
    ): ApiRequest<List<GameRow>> = apiRows(
        at(username, "games"),
        params(
            "result" to result?.key,
            "src" to sources.csv(),
            "legend" to "1".takeIf { againstLegend },
            "q" to search,
            "pool" to pool?.key,
            "cursor" to cursor,
            "limit" to limit,
        ),
        ApiAuth.None,
    )

    fun blocks(cursor: String? = null, limit: Int = 20): ApiRequest<List<BlockedPlayer>> =
        apiRows("/api/me/blocks", params("cursor" to cursor, "limit" to limit))

    fun block(username: String): ApiRequest<BlockAnswer> = apiPost("/api/me/blocks", BlockRequest(username))

    fun unblock(username: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "me", "blocks", username))

    private fun at(username: String, vararg rest: String) = WebAddress.of("api", "players", username, *rest)
}

/** The member's own profile. */
object ProfileApi {
    fun overview(): ApiRequest<PlayerProfile> = apiGet("/api/me/profile/overview")

    fun ratingHistory(pool: TimeClass? = null): ApiRequest<RatingHistory> =
        apiGet("/api/me/rating-history", params("pool" to pool?.key))

    fun stats(pool: TimeClass? = null): ApiRequest<PlayerStats> = apiGet("/api/me/stats", params("pool" to pool?.key))

    fun milestones(): ApiRequest<Milestones> = apiGet("/api/me/milestones")

    /** The fields of the edit form. */
    fun profile(): ApiRequest<MyProfile> = apiGet("/api/me/profile")

    fun saveProfile(change: ProfileChange): ApiRequest<MyProfile> = apiPatch(
        "/api/me/profile",
        buildJsonObject {
            change.displayName?.let { put("displayName", it) }
            change.bio?.let { put("bio", JsonPrimitive(it.trim().ifEmpty { null })) }
            change.countryCode?.let { put("countryCode", JsonPrimitive(it.ifEmpty { null })) }
            change.visibility?.let { put("visibility", it.key) }
            change.avatar?.let { put("avatar", RcJson.encodeToJsonElement(AvatarChoice.serializer(), it)) }
        },
    )

    /** Then `ApiClient.upload`, then [saveProfile] with the key. */
    fun avatarUpload(contentType: String, bytes: Int): ApiRequest<AvatarUpload> =
        apiPost("/api/me/avatar/upload-url", AvatarUploadRequest(contentType, bytes))

    fun usernameAvailable(username: String): ApiRequest<UsernameAvailability> =
        apiGet("/api/usernames/availability", params("u" to username))

    fun changeUsername(username: String): ApiRequest<UsernameAnswer> = apiPatch("/api/me/username", UsernameRequest(username))
}

/** Push devices, the copy of all data, and the end of the account. */
object AccountApi {
    fun registerPush(device: PushDevice): ApiRequest<PushDeviceSaved> = apiPost("/api/me/push-devices", device)

    fun removePush(deviceId: String): ApiRequest<Unit> =
        apiDelete<Unit>("/api/me/push-devices").copy(query = params("deviceId" to deviceId))

    /** [signature]: `sig` of the notification. Works without a session. */
    fun pushClicked(id: String, signature: String): ApiRequest<Unit> =
        apiPost("/api/push/clicked", PushClicked(id, signature), auth = ApiAuth.None)

    /** Every device that gets pushes, browsers too. */
    fun pushDevices(): ApiRequest<PushDevices> = apiGet("/api/me/push-subscriptions")

    fun testPush(id: String): ApiRequest<PushTest> = apiPostNothing(WebAddress.of("api", "me", "push-subscriptions", id, "test"))

    fun removePushDevice(id: String): ApiRequest<Unit> = apiDelete(WebAddress.of("api", "me", "push-subscriptions", id))

    fun export(): ApiRequest<DataExport> = apiGet("/api/me/export")

    fun requestExport(): ApiRequest<DataExport> = apiPostNothing("/api/me/export")

    /** An address that works for 10 minutes. */
    fun exportFile(): ApiRequest<String> = apiAddress("/api/me/export/download")

    fun deletionPreview(): ApiRequest<DeletionPreview> = apiGet("/api/me/deletion-preview")

    /** 403 `reverification_required`: run the Clerk step-up, then send it again. */
    fun delete(confirm: String): ApiRequest<DeletedAccount> = apiDelete<DeletedAccount>("/api/me")
        .copy(body = RcJson.encodeToJsonElement(DeleteAccountRequest.serializer(), DeleteAccountRequest(confirm)))
}

/** The membership. Buying happens in Google Play. */
object BillingApi {
    fun membership(): ApiRequest<Membership> = apiGet("/api/billing/membership")

    /** Card and invoices of a web membership. */
    fun details(): ApiRequest<BillingDetails> = apiGet<BillingDetails>("/api/billing/details").copy(timeoutMillis = 10_000)

    /** The PDF of an invoice: an address that works for a short time. 503 `invoice_pending`: again after 10 s. */
    fun invoice(paymentId: String): ApiRequest<String> = apiAddress(WebAddress.of("api", "billing", "invoices", paymentId))

    /** Reads the membership from the payment provider again: "Restore". */
    fun refresh(): ApiRequest<RefreshedBilling> = apiPostNothing("/api/billing/refresh")

    /** Send every purchase of Play Billing here, and acknowledge it only after the answer. Safe to send again. */
    fun applyGooglePurchase(purchase: GooglePurchase): ApiRequest<AppliedPurchase> =
        apiPost("/api/billing/iap/google", purchase)

    // For a membership bought on the web. None of these takes a payment.

    fun cancel(request: CancelRequest): ApiRequest<MembershipAnswer> = apiPost("/api/subscription/cancel", request)

    fun resume(what: ResumeWhat? = null): ApiRequest<MembershipAnswer> = apiPost("/api/subscription/resume", ResumeRequest(what))

    fun pause(key: String): ApiRequest<MembershipAnswer> = apiPost("/api/subscription/pause", PauseRequest(), key)

    /** Takes back a planned change from yearly to monthly. */
    fun keepYearly(): ApiRequest<MembershipOnly> = apiDelete("/api/subscription/change-plan")
}

/** Help, legal texts, search, messages to support, reports. */
object SupportApi {
    fun help(): ApiRequest<HelpCenter> = apiGet("/api/help", params("platform" to "android"), ApiAuth.None)

    fun legal(page: LegalPage): ApiRequest<LegalText> = apiGet(
        WebAddress.of("api", "content", "legal", page.key),
        params("audience" to "app", "platform" to "android"),
        ApiAuth.None,
    )

    fun contact(message: ContactMessage, key: String): ApiRequest<ContactReceipt> =
        apiPost("/api/contact", message, key, ApiAuth.Optional)

    /** Signed in: also the member's own games. [kinds] empty: all. */
    fun search(query: String, kinds: Set<SearchKind> = emptySet(), limit: Int = 4): ApiRequest<SearchResults> =
        apiGet("/api/me/search", params("q" to query, "types" to kinds.csv(), "limit" to limit))

    /** Signed out. */
    fun publicSearch(query: String, kinds: Set<SearchKind> = emptySet(), limit: Int = 4): ApiRequest<SearchResults> =
        apiGet("/api/search", params("q" to query, "types" to kinds.csv(), "limit" to limit), ApiAuth.None)

    fun report(report: Report, key: String): ApiRequest<ReportReceipt> = apiPost("/api/reports", report, key)
}

private const val LONG_TIMEOUT_MILLIS = 60_000L

/** The body of the calls that take an object without fields. */
private val EMPTY = JsonObject(emptyMap())

private inline fun <reified T> apiPostNothing(path: String): ApiRequest<T> = ApiRequest(HttpMethod.POST, path, serializer<T>())

/** Leaves out what is null. */
internal fun params(vararg values: Pair<String, Any?>): List<Pair<String, String>> =
    values.mapNotNull { (name, value) -> value?.let { name to it.toString() } }

private fun Set<WireKey>.csv(): String? = map(WireKey::key).filter(String::isNotEmpty).joinToString(",").ifEmpty { null }

/** A list as `data`: one row that cannot be read is left out, not the page. */
private inline fun <reified T> apiRows(
    path: String,
    query: List<Pair<String, String>>,
    auth: ApiAuth = ApiAuth.Required,
): ApiRequest<List<T>> = ApiRequest(HttpMethod.GET, path, LenientListSerializer(serializer<T>()), query = query, auth = auth)

private fun apiText(path: String, query: List<Pair<String, String>> = emptyList()): ApiRequest<String> =
    apiGet<String>(path, query).copy(format = ApiFormat.Text)

private fun apiAddress(path: String): ApiRequest<String> = apiGet<String>(path).copy(format = ApiFormat.Address)
