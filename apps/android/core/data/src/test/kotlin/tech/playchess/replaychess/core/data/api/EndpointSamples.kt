package tech.playchess.replaychess.core.data.api

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import tech.playchess.replaychess.core.data.model.*
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankSource
import tech.playchess.replaychess.core.data.route.BankView
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.GamePhase
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.TournamentListTab

/** Every endpoint function at least once, with every kind of body. The contract test and the fixture test go through this. */
internal object EndpointSamples {
    private const val REF = "cmxf814kvxykm9wdry95a7m5q"
    private const val UUID = "3f2b8c1e-9d4a-4c6b-8f10-2a7e5d9c4b31"
    private const val NOW = "2026-12-24T18:30:00.000Z"
    private const val FEN = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 3 3"
    private val key = UUID
    private val filter = BankFilter("fork", GamePhase.Middlegame, BankSource.Own)

    val attempt = Attempt(
        clientAttemptId = UUID, sessionRef = REF, itemId = "i1", cardRef = "m_abc123", puzzleId = null, kind = ItemKind.Mistake,
        solved = true, firstTry = true, hintsUsed = 0, wrongMovesUci = listOf("e2e4"), solutionShown = false, timeMs = 8_200,
        grade = Grade.Good, suggestedGrade = Grade.Good, cardReps = 2, reviewedAt = NOW,
    )
    private val puzzle = attempt.copy(
        sessionRef = null, itemId = null, cardRef = null, puzzleId = "00sHx", kind = ItemKind.Puzzle, grade = null, cardReps = null,
        stale = true,
    )
    private val lessonEvents = LessonEvents(
        runId = UUID,
        events = listOf(
            LessonEvent.Start(1, resume = false, contentVersion = 1),
            LessonEvent.Checkpoint(2, ply = 33, CheckpointResult.AfterWrong),
            LessonEvent.Position(3, ply = 40),
            LessonEvent.Complete(4, hints = 1, shown = 0, firstTry = 2, durationMs = 180_000),
        ),
        from = LessonEntryPoint.Legend,
    )

    val all: List<ApiRequest<*>> = listOf(
        SystemApi.info(), SystemApi.health(), SystemApi.socketToken(), SystemApi.returnTarget("/legends/paul-morphy"),

        MeApi.me(), MeApi.home(), MeApi.badges(), MeApi.preferences(), MeApi.consent(),
        MeApi.saveOnboarding(OnboardingChange(timeZone = "Europe/London", step = "goals", goals = listOf("stop_blundering"))),
        MeApi.saveOnboarding(OnboardingChange(ratingBand = "r1200_1600", initialRating = 1400, dailyMinutes = 10, complete = true)),
        MeApi.savePreferences(buildJsonObject { putJsonObject("board") { put("theme", "walnut") } }, baseVersion = 4),
        MeApi.saveConsent(ConsentRequest(analytics = true, method = ConsentMethod.AcceptAll)),
        MeApi.saveConsent(ConsentRequest(analytics = false, method = ConsentMethod.Reject, anonId = "abcdEFGH0123_-xy")),

        LinkedAccountsApi.list(), LinkedAccountsApi.imports(), LinkedAccountsApi.lookupChessCom("hikaru"),
        LinkedAccountsApi.preview(AccountProvider.ChessCom, "hikaru"), LinkedAccountsApi.preview(AccountProvider.Lichess),
        LinkedAccountsApi.linkChessCom("hikaru", LinkContext.Settings, key),
        LinkedAccountsApi.linkLichess(
            LichessExchange("code123456", "v".repeat(64), "https://www.playchess.tech/native/lichess", LinkContext.Onboarding),
            key,
        ),
        LinkedAccountsApi.sync(AccountProvider.ChessCom), LinkedAccountsApi.retryImport(REF),
        LinkedAccountsApi.change(AccountProvider.Lichess, AccountChange(autoImport = true, timeZone = "Europe/London")),
        LinkedAccountsApi.unlink(AccountProvider.ChessCom, deleteGames = true),

        PlayApi.hub(), PlayApi.legendResume("morphy-opera-1858"), PlayApi.game(REF), PlayApi.gamePgn(REF),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.Initial, NewGameColor.White, 1200, ClockSeconds(300, 3)), key),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.RandomPosition, ColorChoice.Random.forNewGame(), 800, tc = null), key),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.Opening(REF), tc = null, reason = NewGameReason.Rematch), key),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.Legend(REF), tc = null, parentGameRef = REF), key),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.Position(REF), tc = null), key),
        PlayApi.createGame(NewGame(GameMode.Bot, GameStart.Shared("ab12cd34"), tc = null), key),
        PlayApi.createGame(
            NewGame(GameMode.LegendBot, GameStart.LegendPosition("morphy-opera-1858"), tc = null, entry = LegendEntry.PlayHub),
            key,
        ),
        PlayApi.checkpoint(REF, GameCheckpoint(3, listOf("e2e4", "e7e5"), listOf(299_000, 298_500), Assists(hints = 1))),
        PlayApi.complete(
            REF,
            GameCompletion(
                4, listOf("e2e4", "e7e5"), listOf(299_000, 298_500), CompletionResult.Black, EndMethod.Resignation,
                endedAtClient = 1_798_137_000_000, finalClocksMs = Sides(299_000, 298_500),
            ),
        ),
        PlayApi.createChallenge(NewChallenge(ChallengeStart.Start, tc = "5+3"), key),
        PlayApi.createChallenge(
            NewChallenge(
                ChallengeStart.Legend, positionSlug = "morphy-opera-1858", tc = "10+0", color = ColorChoice.White, rated = false,
                rematchOf = REF,
            ),
            key,
        ),
        PlayApi.createChallenge(NewChallenge(ChallengeStart.Shared, sharedCode = "ab12cd34", tc = "3+2"), key),
        PlayApi.challenge("FD04YWPM"), PlayApi.acceptChallenge("FD04YWPM"), PlayApi.declineChallenge("FD04YWPM"),
        PlayApi.cancelChallenge("FD04YWPM"),
        PlayApi.sharePosition(NewSharedPosition(fen = FEN, note = "Look"), key),
        PlayApi.sharePosition(NewSharedPosition(sourceGameRef = REF, sourcePly = 12), key),
        PlayApi.sharedPosition("ab12cd34"), PlayApi.unsharePosition("ab12cd34"),
        PlayApi.practiceFromGame(REF, 32), PlayApi.practiceFromPosition(REF), PlayApi.practiceFromFen(FEN),

        GamesApi.mine(),
        GamesApi.mine(
            GamesFilter(
                "morphy", setOf(GameResult.Win, GameResult.Draw), setOf(TimeClass.Blitz), setOf(GameOrigin.ChessCom),
                withMoments = true, againstLegend = true, tournament = "endgame-evening",
            ),
            cursor = "djEuMS4", select = REF, limit = 0,
        ),
        GamesApi.reviewBatch(listOf(REF), key), GamesApi.pgnOf(listOf(REF)), GamesApi.pgnOfAll(),

        ReviewApi.review(REF), ReviewApi.status(REF), ReviewApi.analyse(REF), ReviewApi.retry(REF),
        ReviewApi.saveProgress(
            REF,
            ProgressUpdate(
                1,
                listOf(
                    ProgressEvent(ProgressEventType.Viewed, 32, NOW),
                    ProgressEvent(ProgressEventType.Attempt, 32, NOW, uci = "f1f5", correct = true),
                    ProgressEvent(ProgressEventType.PlanPicked, 32, NOW, chip = MomentPlan.Attack),
                ),
            ),
        ),
        ReviewApi.keepMoment(REF, 32, inBank = true), ReviewApi.finish(REF), ReviewApi.complete(REF), ReviewApi.pgn(REF),
        ReviewApi.legend(REF), ReviewApi.legend(REF, withExplanation = true), ReviewApi.computeLegend(REF),
        ReviewApi.share(REF, ShareRequest(showUsername = false, momentPly = 32, from = ShareFrom.Complete), key),
        ReviewApi.shared("ab12cd34"), ReviewApi.showUsername("ab12cd34", true), ReviewApi.unshare("ab12cd34"),

        TrainApi.today(), TrainApi.bank(), TrainApi.bank(BankView.Due, filter), TrainApi.bankNext("djEuMS4", BankView.All, filter),
        TrainApi.themes(),
        TrainApi.createSession(NewSession.Daily(), key),
        TrainApi.createSession(NewSession.Bank(SessionSource.Bank, filter.forNewSession(), listOf("m_abc123"), REF, true), key),
        TrainApi.createSession(NewSession.Bank(SessionSource.Hub, BankFilter().forNewSession()), key),
        TrainApi.createSession(NewSession.Puzzles(SessionSource.Picker, "fork", 10), key),
        TrainApi.createSession(NewSession.Practice(REF), key),
        TrainApi.createSession(NewSession.Weakness(pattern = "rc:fork", size = 10, mix = true), key),
        TrainApi.createSession(NewSession.Openings(SessionSource.Hub), key),
        TrainApi.session(REF), TrainApi.summary(REF), TrainApi.extend(REF, "i10"), TrainApi.end(REF, EndReason.Done),
        TrainApi.attempts(listOf(attempt, puzzle).map { RcJsonWithNulls.encodeToJsonElement(Attempt.serializer(), it).jsonObject }),
        TrainApi.skip("m_abc123", null), TrainApi.skip("m_abc123", REF), TrainApi.removeCard("m_abc123"),
        TrainApi.prefs(), TrainApi.savePrefs(TrainPrefsChange(timeZone = "Europe/London", dayStartHour = 4, releaseHour = 7)),
        TrainApi.savePrefs(TrainPrefsChange(bankDailyCap = 20, newPerDay = 10, autoGrade = true)),
        TrainApi.weakness(), TrainApi.recomputeWeakness(), TrainApi.weaknessSeen(3),
        TrainApi.recomputeWeakness(RecomputeRequest(listOf(WeaknessTimeClass.Blitz, WeaknessTimeClass.Rapid), 6)),

        CoachApi.gameContext(REF), CoachApi.gameContext(REF, 32, explain = true), CoachApi.generalContext(), CoachApi.suggestions(),
        CoachApi.messages(REF, "djEuMS4"), CoachApi.message(REF), CoachApi.stop(REF), CoachApi.stop(UUID),
        CoachApi.hint(HintQuestion(FEN, 1, "f3f7", listOf("f3f7"))),
        CoachApi.rate(REF, CoachFeedback(CoachRating.Down, FeedbackReason.WrongMove, "No")),
        CoachApi.ask(CoachQuestion(UUID, gameRef = REF, ply = 32, kind = CoachKind.Chip, chipKey = "why_bad", question = "Why?")),
        CoachApi.ask(CoachQuestion(UUID, CoachScope.General, kind = CoachKind.Typed, question = "What now?")),
        CoachApi.ask(
            CoachQuestion(UUID, threadRef = REF, gameRef = REF, ply = 3, kind = CoachKind.WhatIf, question = "Qf7?", whatIfUci = "f3f7"),
        ),
        CoachApi.retry(REF),

        LearnApi.lesson("morphy-opera-game"), LearnApi.progress(), LearnApi.progressOf("paul-morphy"),
        LearnApi.saveEvents("morphy-opera-game", RcJson.encodeToJsonElement(LessonEvents.serializer(), lessonEvents).jsonObject),
        LearnApi.saveDrill(
            "ruy-lopez",
            RcJson.encodeToJsonElement(DrillResult.serializer(), DrillResult(UUID, 1, 0, 45_000, NOW)).jsonObject,
        ),

        CatalogApi.legends("0a1b2c3d"), CatalogApi.legend("paul-morphy"), CatalogApi.lessons(),
        CatalogApi.openings("ruy", "c", "djEuMS4", "0a1b2c3d"), CatalogApi.opening("ruy-lopez"), CatalogApi.openingIndex("c"),
        CatalogApi.positions("legend-practice", "attack", "morphy", "djEuMS4", 50, "0a1b2c3d"), CatalogApi.position("morphy-opera-1858"),

        TournamentsApi.list(TournamentListTab.Live, "djEuMS4"), TournamentsApi.mine(), TournamentsApi.tournament("endgame-evening"),
        TournamentsApi.participants("endgame-evening", "vera", "djEuMS4"), TournamentsApi.standings("endgame-evening", 50, 50, 7),
        TournamentsApi.myState("endgame-evening"), TournamentsApi.join("endgame-evening"),
        TournamentsApi.join("endgame-evening", "FD04YWPM"), TournamentsApi.leave("endgame-evening"),
        TournamentsApi.start("endgame-evening"), TournamentsApi.end("endgame-evening"), TournamentsApi.results("endgame-evening"),
        TournamentsApi.myResults("endgame-evening"), TournamentsApi.invite("FD04YWPM", "vera_b"),

        PlayersApi.search("vera"), PlayersApi.profile("vera_b"), PlayersApi.viewer("vera_b"),
        PlayersApi.ratingHistory("vera_b", TimeClass.Blitz), PlayersApi.stats("vera_b", TimeClass.Rapid),
        PlayersApi.milestones("vera_b"), PlayersApi.games("vera_b"),
        PlayersApi.games(
            "vera_b", GameResult.Win, setOf(GameOrigin.Replay, GameOrigin.Lichess), true, "tal", TimeClass.Blitz, "djEuMS4",
        ),
        PlayersApi.blocks("djEuMS4"), PlayersApi.block("vera_b"), PlayersApi.unblock("vera_b"),

        ProfileApi.overview(), ProfileApi.ratingHistory(TimeClass.Blitz), ProfileApi.stats(), ProfileApi.milestones(),
        ProfileApi.profile(), ProfileApi.usernameAvailable("night_owl"), ProfileApi.changeUsername("night_owl"),
        ProfileApi.saveProfile(ProfileChange("Night Owl", "I like endgames.", "GB", ProfileVisibility.Public, AvatarChoice.Initials)),
        ProfileApi.saveProfile(ProfileChange(bio = "", countryCode = "", avatar = AvatarChoice.Upload("avatars/$REF/$UUID.webp"))),
        ProfileApi.avatarUpload("image/webp", 120_000),

        AccountApi.registerPush(PushDevice(token = "t".repeat(152), appId = "tech.playchess.app", deviceId = UUID, appVersion = "1.0.0 (1)")),
        AccountApi.removePush(UUID), AccountApi.pushClicked(REF, "s".repeat(32)), AccountApi.pushDevices(), AccountApi.testPush(REF),
        AccountApi.removePushDevice(REF), AccountApi.export(), AccountApi.requestExport(), AccountApi.exportFile(),
        AccountApi.deletionPreview(), AccountApi.delete("night_owl"),

        BillingApi.membership(), BillingApi.details(), BillingApi.invoice("inv_123"), BillingApi.refresh(),
        BillingApi.applyGooglePurchase(GooglePurchase("coaching", "p".repeat(60))),
        BillingApi.cancel(CancelRequest(CancelFeedback.TooExpensive, "Bye", "pause")), BillingApi.resume(),
        BillingApi.resume(ResumeWhat.Pause), BillingApi.pause(key), BillingApi.keepYearly(),

        SupportApi.help(), SupportApi.legal(LegalPage.DeleteAccount), SupportApi.legal(LegalPage.Terms),
        SupportApi.contact(
            ContactMessage("Owl", "owl@example.com", ContactTopic.Bug, "The board is upside down.", ContactContext("/play", "abc")),
            key,
        ),
        SupportApi.search("morphy", setOf(SearchKind.Legend, SearchKind.Game)), SupportApi.publicSearch("morphy"),
        SupportApi.report(Report.Player(REF, ReportReason.InappropriateName, "Look"), key),
        SupportApi.report(Report.Game(REF, REF, ReportReason.Cheating), key),
        SupportApi.report(Report.CoachAnswer(REF, ReportReason.Wrong), key),
        SupportApi.report(Report.SharedPosition("ab12cd34", ReportReason.Abuse), key),
        SupportApi.report(Report.BankPosition("m_abc123", ReportReason.BetterMove, fen = FEN), key),
        SupportApi.report(Report.Puzzle("00sHx", ReportReason.WrongSolution, fen = FEN), key),
    )
}
