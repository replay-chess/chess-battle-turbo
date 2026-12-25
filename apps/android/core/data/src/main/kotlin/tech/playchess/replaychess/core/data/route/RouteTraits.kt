package tech.playchess.replaychess.core.data.route

/** What the shell draws around a screen. */
enum class RouteChrome {
    /** Root of a tab: brand mark, avatar and the tab bar. */
    TabRoot,

    /** A pushed screen: back button, title slot, and the tab bar. */
    Detail,

    /** The whole window. The screen draws its own bars; the tab bar is gone (a control bar or the tab bar, never both). */
    Immersive,

    /** A bottom sheet over the current screen. */
    Sheet,
}

/** True when the route is the root of [tab] and lives there instead of being pushed. */
val AppRoute.isTabRoot: Boolean
    get() = chrome == RouteChrome.TabRoot

val AppRoute.chrome: RouteChrome
    get() = when (this) {
        AppRoute.Home, is AppRoute.Play, AppRoute.Train, is AppRoute.Learn, is AppRoute.Games -> RouteChrome.TabRoot

        is AppRoute.Queue, is AppRoute.ChallengeShare, is AppRoute.ChallengeInvite, is AppRoute.LegendGame, is AppRoute.Game,
        is AppRoute.SharedPosition, is AppRoute.TrainSession, is AppRoute.OpeningDrill, is AppRoute.Lesson,
        is AppRoute.Review, is AppRoute.ReviewComplete, is AppRoute.ReviewShare, is AppRoute.SharedReview,
        is AppRoute.LegendCompare, is AppRoute.ReviewCoach, is AppRoute.Coach, is AppRoute.Practice,
        is AppRoute.SignIn, is AppRoute.SignUp, AppRoute.ResetPassword, is AppRoute.Onboarding, is AppRoute.Paywall,
        -> RouteChrome.Immersive

        AppRoute.AccountMenu, AppRoute.PrivacyChoices, is AppRoute.Report, AppRoute.Offline, is AppRoute.NotificationPrompt ->
            RouteChrome.Sheet

        is AppRoute.Search, is AppRoute.Tournaments, is AppRoute.Tournament, is AppRoute.TournamentJoin,
        is AppRoute.TournamentInvite, is AppRoute.TournamentResults, is AppRoute.MistakeBank, is AppRoute.SessionSummary,
        is AppRoute.WeaknessProfile, is AppRoute.Legend, is AppRoute.LegendPosition, is AppRoute.Opening,
        is AppRoute.Profile, is AppRoute.Player, is AppRoute.PlayerByRef, AppRoute.ProfileEdit, AppRoute.Settings,
        is AppRoute.SettingsDetail, AppRoute.BlockedPlayers, is AppRoute.Help, is AppRoute.Contact, AppRoute.HowWeGrade,
        is AppRoute.Legal, is AppRoute.NotFound,
        -> RouteChrome.Detail
    }

/** The tab a link to this route selects, or null when it opens over whatever tab is current. */
val AppRoute.tab: AppTab?
    get() = when (this) {
        AppRoute.Home -> AppTab.Home

        is AppRoute.Play, is AppRoute.Queue, is AppRoute.ChallengeShare, is AppRoute.ChallengeInvite, is AppRoute.LegendGame,
        is AppRoute.Game, is AppRoute.SharedPosition, is AppRoute.Tournaments, is AppRoute.Tournament,
        is AppRoute.TournamentJoin, is AppRoute.TournamentInvite, is AppRoute.TournamentResults,
        -> AppTab.Play

        AppRoute.Train, is AppRoute.MistakeBank, is AppRoute.TrainSession, is AppRoute.SessionSummary,
        is AppRoute.WeaknessProfile,
        -> AppTab.Train

        is AppRoute.Learn, is AppRoute.Legend, is AppRoute.LegendPosition, is AppRoute.Opening, is AppRoute.OpeningDrill,
        is AppRoute.Lesson,
        -> AppTab.Learn

        is AppRoute.Games, is AppRoute.Review, is AppRoute.ReviewComplete, is AppRoute.ReviewShare,
        is AppRoute.SharedReview, is AppRoute.LegendCompare, is AppRoute.ReviewCoach, is AppRoute.Practice,
        -> AppTab.Review

        is AppRoute.Coach, is AppRoute.Search, is AppRoute.Profile, is AppRoute.Player, is AppRoute.PlayerByRef,
        AppRoute.ProfileEdit, AppRoute.Settings, is AppRoute.SettingsDetail, AppRoute.AccountMenu, is AppRoute.Paywall,
        is AppRoute.SignIn, is AppRoute.SignUp, AppRoute.ResetPassword, is AppRoute.Onboarding, is AppRoute.Help,
        is AppRoute.Contact, is AppRoute.Legal, is AppRoute.Report, AppRoute.BlockedPlayers, AppRoute.PrivacyChoices,
        AppRoute.HowWeGrade, is AppRoute.NotFound, AppRoute.Offline, is AppRoute.NotificationPrompt,
        -> null
    }

/** True when the screen has something to show without a session. Every other route waits behind sign-in. */
val AppRoute.worksSignedOut: Boolean
    get() = when (this) {
        is AppRoute.ChallengeInvite, is AppRoute.SharedPosition, is AppRoute.SharedReview, is AppRoute.Tournaments,
        is AppRoute.Tournament, is AppRoute.TournamentJoin, is AppRoute.TournamentInvite, is AppRoute.TournamentResults,
        is AppRoute.Learn, is AppRoute.Legend, is AppRoute.LegendPosition, is AppRoute.Opening, is AppRoute.OpeningDrill,
        is AppRoute.Player, is AppRoute.PlayerByRef, is AppRoute.Search,
        is AppRoute.SignIn, is AppRoute.SignUp, AppRoute.ResetPassword, is AppRoute.Help, is AppRoute.Contact, is AppRoute.Legal,
        AppRoute.AccountMenu, is AppRoute.Report, AppRoute.PrivacyChoices, AppRoute.HowWeGrade,
        is AppRoute.NotFound, AppRoute.Offline,
        -> true

        AppRoute.Home, is AppRoute.Coach, is AppRoute.Play, is AppRoute.Queue, is AppRoute.ChallengeShare,
        is AppRoute.LegendGame, is AppRoute.Game, AppRoute.Train, is AppRoute.MistakeBank, is AppRoute.TrainSession,
        is AppRoute.SessionSummary, is AppRoute.WeaknessProfile, is AppRoute.Lesson, is AppRoute.Games, is AppRoute.Review,
        is AppRoute.ReviewComplete, is AppRoute.ReviewShare, is AppRoute.LegendCompare, is AppRoute.ReviewCoach,
        is AppRoute.Practice, is AppRoute.Profile, AppRoute.ProfileEdit, AppRoute.Settings, is AppRoute.SettingsDetail,
        AppRoute.BlockedPlayers, is AppRoute.Paywall, is AppRoute.Onboarding, is AppRoute.NotificationPrompt,
        -> false
    }

/** Short name for the back button of the next screen and for screen readers. */
val AppRoute.label: String
    get() = when (this) {
        AppRoute.Home -> "Home"
        is AppRoute.Coach, is AppRoute.ReviewCoach -> "Coach"
        is AppRoute.Search -> "Search"
        is AppRoute.Play -> "Play"
        is AppRoute.Queue -> "Finding an Opponent"
        is AppRoute.ChallengeShare, is AppRoute.ChallengeInvite -> "Challenge"
        is AppRoute.LegendGame -> "Legend Practice"
        is AppRoute.Game -> "Game"
        is AppRoute.SharedPosition -> "Shared Position"
        is AppRoute.Tournaments -> "Tournaments"
        is AppRoute.Tournament, is AppRoute.TournamentJoin, is AppRoute.TournamentInvite -> "Tournament"
        is AppRoute.TournamentResults -> "Results"
        AppRoute.Train -> "Train"
        is AppRoute.MistakeBank -> "Mistake Bank"
        is AppRoute.TrainSession -> "Training"
        is AppRoute.SessionSummary -> "Summary"
        is AppRoute.WeaknessProfile -> "Weakness Profile"
        is AppRoute.Learn -> when (section) {
            is LearnSection.Legends -> "Legends"
            is LearnSection.Positions -> "Positions"
            is LearnSection.Openings -> "Openings"
            LearnSection.LegendsGuide, LearnSection.OpeningsGuide -> "Learn"
        }
        is AppRoute.Legend -> "Legend"
        is AppRoute.LegendPosition -> "Legend Position"
        is AppRoute.Opening -> "Opening"
        is AppRoute.OpeningDrill -> "Drill"
        is AppRoute.Lesson -> "Lesson"
        is AppRoute.Games -> "My Games"
        is AppRoute.Review, is AppRoute.ReviewComplete -> "Review"
        is AppRoute.ReviewShare -> "Share"
        is AppRoute.SharedReview -> "Shared Review"
        is AppRoute.LegendCompare -> "Compare"
        is AppRoute.Practice -> "Practice"
        is AppRoute.Profile, is AppRoute.Player, is AppRoute.PlayerByRef -> "Profile"
        AppRoute.ProfileEdit -> "Edit Profile"
        AppRoute.Settings -> "Settings"
        is AppRoute.SettingsDetail -> when (section) {
            SettingsSection.Board -> "Board"
            SettingsSection.Pieces -> "Pieces"
            SettingsSection.Sounds -> "Sounds"
            SettingsSection.Training -> "Training"
            SettingsSection.Appearance -> "Appearance"
            SettingsSection.Notifications -> "Notifications"
            SettingsSection.Account -> "Account"
            SettingsSection.Connected -> "Connected Accounts"
            SettingsSection.Membership -> "Membership"
        }
        AppRoute.BlockedPlayers -> "Blocked Players"
        AppRoute.PrivacyChoices -> "Privacy"
        is AppRoute.Report -> "Report"
        AppRoute.AccountMenu -> "Account"
        is AppRoute.NotFound -> "Not Found"
        AppRoute.Offline -> "Offline"
        is AppRoute.NotificationPrompt -> "Notifications"
        is AppRoute.Paywall -> "Membership"
        is AppRoute.SignIn -> "Sign In"
        is AppRoute.SignUp -> "Create Account"
        AppRoute.ResetPassword -> "Reset Password"
        is AppRoute.Onboarding -> "Set Up"
        is AppRoute.Help -> "Help"
        is AppRoute.Contact -> "Contact"
        AppRoute.HowWeGrade -> "How We Grade"
        is AppRoute.Legal -> when (document) {
            LegalDocument.Privacy -> "Privacy"
            LegalDocument.Terms -> "Terms"
            LegalDocument.Cookies -> "Cookies"
            LegalDocument.Licenses -> "Licences"
        }
    }
