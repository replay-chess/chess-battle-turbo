package tech.playchess.replaychess.core.data.route

/** At least one of every route, with and without its parameters. */
internal object RouteSamples {
    private const val REF = "cmdh0abcdefghijklmnopqrst"
    private const val CODE = "8KQ2XM7P"

    private val starts: List<SessionStart> = listOf(
        SessionStart.Resume(REF),
        SessionStart.Daily(),
        SessionStart.Bank(),
        SessionStart.Bank(BankFilter("fork", GamePhase.Opening, BankSource.Own), practice = true, source = SessionSource.Bank),
        SessionStart.Bank(source = SessionSource.Home),
        SessionStart.Cards(listOf("m_1"), SessionSource.SolveOne),
        SessionStart.Cards(listOf("m_1", "o_2")),
        SessionStart.Game(REF),
        SessionStart.Puzzles(),
        SessionStart.Puzzles("rc:timePressure", 5, pickTheme = true, source = SessionSource.Weakness),
        SessionStart.Weakness("fork", 10, mix = true),
        SessionStart.Openings(),
        SessionStart.Again(REF),
    )

    private val sections: List<LearnSection> = listOf(
        LearnSection.Legends(),
        LearnSection.Legends("josé & co", LegendEra.Romantic),
        LearnSection.Positions(),
        LearnSection.Positions("opera-game", listOf("fork", "mateIn2")),
        LearnSection.Openings(),
        LearnSection.Openings('c', "caro kann"),
        LearnSection.LegendsGuide,
        LearnSection.OpeningsGuide,
    )

    private val reports: List<ReportTarget> = listOf(
        ReportTarget.Player(REF, "Tal Fan"),
        ReportTarget.Player(REF, "Tal Fan", "tal_fan"),
        ReportTarget.Game(REF, REF, "Tal Fan", "tal_fan"),
        ReportTarget.Tournament("Friday Arena", REF, "vera_b"),
        ReportTarget.CoachAnswer(REF),
        ReportTarget.SharedPosition(CODE.lowercase()),
        ReportTarget.Mistake("m_1", "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1"),
        ReportTarget.Puzzle("00sHx", "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1"),
    )

    val all: List<AppRoute> = listOf(
        AppRoute.Home,
        AppRoute.Coach(),
        AppRoute.Coach("Why 5+3? 100% & more", "palette"),
        AppRoute.Search("tal"),
        AppRoute.Play(),
        AppRoute.Play(
            PlaySetup(
                tab = PlayTab.Friend,
                position = "opera-game",
                clock = ClockPreset.Rapid15Plus10,
                color = ColorChoice.White,
                botStrength = 2000,
                friendStart = FriendStart.Start,
                rated = true,
                onlineStart = OnlineStart.Legend,
                opponent = "tal_fan",
                opening = REF,
                source = "game_over",
            ),
        ),
        AppRoute.Queue(ClockPreset.Bullet2Plus1),
        AppRoute.Queue(ClockPreset.Blitz5, ColorChoice.Black, OnlineStart.Start, false),
        AppRoute.ChallengeShare(CODE),
        AppRoute.ChallengeInvite(CODE),
        AppRoute.LegendGame("opera-game", LegendEntry.Next, ColorChoice.White),
        AppRoute.Game(REF),
        AppRoute.SharedPosition(CODE.lowercase()),
        AppRoute.Tournaments(),
        AppRoute.Tournaments(TournamentListTab.Finished, "friday", "monday"),
        AppRoute.Tournament("friday"),
        AppRoute.Tournament("friday", ArenaView.Standings),
        AppRoute.TournamentJoin("friday", CODE, "x.123456", autoJoin = true),
        AppRoute.TournamentInvite(CODE),
        AppRoute.TournamentResults("friday", CODE),
        AppRoute.Train,
        AppRoute.MistakeBank(),
        AppRoute.MistakeBank(BankView.All, BankFilter("pin", GamePhase.Middlegame, BankSource.Missed), "m_9"),
        AppRoute.SessionSummary(REF),
        AppRoute.SessionSummary(REF, 12),
        AppRoute.WeaknessProfile(),
        AppRoute.WeaknessProfile(WeaknessTab.Openings, source = "nav"),
        AppRoute.WeaknessProfile(drill = "hanging-piece"),
        AppRoute.Legend("mikhail-tal"),
        AppRoute.LegendPosition("opera-game"),
        AppRoute.Opening("ruy-lopez"),
        AppRoute.OpeningDrill("ruy-lopez"),
        AppRoute.Lesson("tal-attack", LessonSource.Weakness),
        AppRoute.Games(),
        AppRoute.Games(
            GamesFilter(
                "o'kelly",
                listOf(GameResultFilter.Loss, GameResultFilter.Draw),
                listOf(SpeedFilter.Blitz),
                true,
                GameSource.Lichess,
                "friday",
            ),
        ),
        AppRoute.Review(REF),
        AppRoute.Review(REF, 0, 2, ReviewTab.Coach, "home"),
        AppRoute.ReviewComplete(REF),
        AppRoute.ReviewShare(REF),
        AppRoute.SharedReview(CODE.lowercase()),
        AppRoute.LegendCompare(REF, CompareTab.Practice, 14),
        AppRoute.ReviewCoach(REF, 14, explain = true, question = "Why?", source = "summary"),
        AppRoute.Practice(PracticeStart.Game(REF, 3), "summary"),
        AppRoute.Practice(PracticeStart.Position(REF)),
        AppRoute.Practice(PracticeStart.Fen("8/8/8/4k3/8/8/4P3/4K3 w - - 0 1")),
        AppRoute.Profile(ProfileTab.Milestones, RatingPool.Rapid),
        AppRoute.Player("tal_fan", ProfileTab.Games, RatingPool.Daily),
        AppRoute.PlayerByRef(REF),
        AppRoute.ProfileEdit,
        AppRoute.BlockedPlayers,
        AppRoute.PrivacyChoices,
        AppRoute.NotFound("/game/short"),
        AppRoute.Offline,
        AppRoute.NotificationPrompt(NotificationEntry.BankAdd),
        AppRoute.HowWeGrade,
        AppRoute.Settings,
        AppRoute.AccountMenu,
        AppRoute.Paywall(),
        AppRoute.Paywall(PaywallReason.Paused, "/train/bank?view=due"),
        AppRoute.SignIn(),
        AppRoute.SignIn("/t/friday/join?c=8KQ2XM7P&autojoin=1"),
        AppRoute.SignUp("/play"),
        AppRoute.ResetPassword,
        AppRoute.Onboarding(),
        AppRoute.Help("delete-account"),
        AppRoute.Contact(ContactTopic.Bug, "req 1"),
    ) +
        reports.map(AppRoute::Report) +
        starts.map(AppRoute::TrainSession) +
        sections.map(AppRoute::Learn) +
        SettingsSection.entries.map(AppRoute::SettingsDetail) +
        OnboardingStep.entries.map(AppRoute::Onboarding) +
        LegalDocument.entries.map(AppRoute::Legal)
}
