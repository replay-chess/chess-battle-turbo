import Foundation

/// Every destination of the app (ARCHITECTURE §2.2).
///
/// `LinkRouter` makes routes from web paths, universal links and pushes; `webPath` is the way back. `traits` says which
/// tab, which feature and how a route is shown. A feature draws its routes in `FeatureModule.screen(for:)`.
public enum AppRoute: Hashable, Sendable {
    // MARK: Home
    case home

    // MARK: Play
    /// The Play hub, root of the Play tab.
    case play(PlayHubLink = PlayHubLink())
    /// Looks for an opponent.
    case queue(QueueLink)
    /// The creator's share screen of a friend challenge.
    case challenge(code: String)
    /// Accept a friend's challenge. The creator is sent to `challenge`.
    case join(code: String)
    /// Set up a game from a legend position.
    case legendStart(slug: String, entry: LegendEntry? = nil, color: ColorChoice? = nil)
    /// A position somebody shared.
    case sharedPosition(code: String)

    // MARK: Game
    /// A live or finished game: as a player, or as a spectator.
    case game(ref: String)

    // MARK: Tournaments
    case tournaments(tab: TournamentListTab? = nil, selected: String? = nil)
    /// The lobby, the arena or the result, whatever the tournament's phase is.
    case tournament(slug: String, view: TournamentView? = nil, code: String? = nil)
    case tournamentJoin(slug: String, code: String? = nil, inviter: String? = nil)
    /// An invite link that carries only a code: look the tournament up, then show `tournamentJoin`.
    case tournamentInvite(code: String, inviter: String? = nil)
    case tournamentResults(slug: String)

    // MARK: Train
    case train
    case mistakeBank(BankLink = BankLink())
    /// The runner. It creates or resumes a session when it opens.
    case trainSession(TrainSessionLink)
    /// `graded` = answers graded on this device, shown until the server has counted them.
    case trainSummary(ref: String, graded: Int? = nil)
    case weaknessProfile
    /// The Weakness Profile with the drill sheet of one pattern open.
    case weaknessDrill(pattern: String)

    // MARK: Learn
    /// The legends catalogue, root of the Learn tab.
    case legends
    case legend(slug: String)
    case legendPositions
    case legendPosition(slug: String)
    case legendsGuide
    case openings
    /// One ECO family, "a" to "e".
    case openingsFamily(String)
    case opening(slug: String)
    case openingsGuide
    case openingDrill(slug: String)
    case lesson(slug: String, from: LessonSource? = nil)
    case lessonComplete(slug: String)
    case search

    // MARK: Review
    /// My Games, root of the Review tab.
    case games(GamesFilter = GamesFilter())
    case review(ReviewLink)
    case reviewComplete(ref: String)
    case reviewShare(ref: String)
    case legendCompare(ref: String, tab: LegendCompareTab? = nil, ply: Int? = nil)
    case practice(PracticeStart)

    // MARK: Coach
    case coach(CoachLink = CoachLink())

    // MARK: Profile
    /// The signed-in person's own profile.
    case profile(tab: ProfileTab? = nil)
    case player(username: String, tab: ProfileTab? = nil)
    /// An old link with an id. The server answers with the username.
    case playerRef(String)
    case profileEdit
    /// The report sheet of every feature. Signed out it shows the address to write to.
    case report(ReportTarget)

    // MARK: Settings
    /// The sheet behind the avatar.
    case account
    /// The list, or one section of it.
    case settings(SettingsSection? = nil)
    case blockedPlayers
    /// Analytics and error replay.
    case privacyChoices
    case help
    case contact
    case howWeGrade
    case legal(LegalPage)
    /// The server is closed for planned work.
    case maintenance
    /// This build is too old.
    case updateRequired
    /// A link that leads nowhere. `path` as it was opened, for the person to compare.
    case notFound(path: String? = nil)
    /// The app's own question before the system's one about notifications. Screens present it whenever the moment is right;
    /// the shell drops it when it was asked already or the answer is known.
    case notificationPrompt(NotificationPromptEntry)
    /// What works without a connection: behind the "Offline" chip.
    case offline

    // MARK: Membership
    case membership
    case paywall(PaywallReason, context: PaywallContext = .coaching)

    // MARK: Auth
    case signIn
    case signUp
    case resetPassword
    case onboarding(OnboardingStep? = nil)
    /// Lichess answered the link request. `state` belongs to the request that is waiting for it.
    case lichessCallback(code: String?, state: String?, error: String?)
}

// MARK: - Traits

/// Who may see a route. A public screen shows its own signed-out state.
public enum RouteAccess: Hashable, Sendable {
    case anyone
    /// Signed out: keep the route, sign in, then open it.
    case user
    /// For members. A signed-in person without a membership still opens the screen: it shows the paywall card in place.
    case member
}

public enum RoutePresentation: Hashable, Sendable {
    case push
    case sheet
    case fullScreen
}

public enum RouteTopBar: Hashable, Sendable {
    /// Logo, wordmark and the avatar.
    case brand
    /// Back with the parent's name, a centred title, the screen's own actions.
    case detail
    /// The screen draws its own.
    case none
}

public struct RouteTraits: Hashable, Sendable {
    public var feature: AppFeature
    /// The tab a link opens it in. Nil = the current tab.
    public var tab: AppTab?
    public var access: RouteAccess
    public var presentation: RoutePresentation
    public var topBar: RouteTopBar
    /// Takes the whole screen: a game, a review, a runner.
    public var hidesTabBar: Bool
    /// The edge swipe goes back. Off where leaving needs a question or where pieces are dragged near the edge.
    public var allowsSwipeBack: Bool
    /// The bar's title until the screen sets its own; also the parent label of the screens above it.
    public var title: String

    init(
        _ feature: AppFeature, _ title: String, tab: AppTab? = nil, access: RouteAccess = .user,
        presentation: RoutePresentation = .push, topBar: RouteTopBar = .detail, hidesTabBar: Bool = false,
        allowsSwipeBack: Bool = true
    ) {
        self.feature = feature
        self.title = title
        self.tab = tab
        self.access = access
        self.presentation = presentation
        self.topBar = topBar
        self.hidesTabBar = hidesTabBar
        self.allowsSwipeBack = allowsSwipeBack
    }

    static func root(_ feature: AppFeature, _ tab: AppTab, access: RouteAccess = .user) -> RouteTraits {
        RouteTraits(feature, tab.title, tab: tab, access: access, topBar: .brand)
    }

    /// A screen that takes the whole phone and has its own bars.
    static func immersive(_ feature: AppFeature, _ title: String, tab: AppTab, access: RouteAccess, swipeBack: Bool = false) -> RouteTraits {
        RouteTraits(feature, title, tab: tab, access: access, topBar: .none, hidesTabBar: true, allowsSwipeBack: swipeBack)
    }
}

extension AppRoute {
    public var traits: RouteTraits {
        switch self {
        case .home: .root(.home, .home)

        case .play: .root(.play, .play)
        case .queue: .immersive(.play, "Find Opponent", tab: .play, access: .member)
        case .challenge: RouteTraits(.play, "Challenge", tab: .play, access: .member)
        case .join: RouteTraits(.play, "Challenge", tab: .play, access: .anyone)
        case .legendStart: RouteTraits(.play, "Legend Practice", tab: .play, access: .member)
        case .sharedPosition: RouteTraits(.play, "Shared Position", tab: .play, access: .anyone)

        case .game: .immersive(.game, "Game", tab: .play, access: .user)

        case .tournaments: RouteTraits(.tournaments, "Tournaments", tab: .play, access: .anyone)
        case .tournament: RouteTraits(.tournaments, "Tournament", tab: .play, access: .anyone)
        case .tournamentJoin, .tournamentInvite: RouteTraits(.tournaments, "Join", tab: .play, access: .anyone)
        case .tournamentResults: RouteTraits(.tournaments, "Results", tab: .play, access: .anyone)

        case .train: .root(.train, .train, access: .member)
        case .mistakeBank: RouteTraits(.train, "Mistake Bank", tab: .train, access: .member)
        case .trainSession: .immersive(.train, "Training", tab: .train, access: .member)
        case .trainSummary: RouteTraits(.train, "Session", tab: .train, access: .member)
        case .weaknessProfile, .weaknessDrill: RouteTraits(.train, "Weakness Profile", tab: .train, access: .member)

        case .legends: .root(.learn, .learn, access: .anyone)
        case .legend: RouteTraits(.learn, "Legend", tab: .learn, access: .anyone)
        case .legendPositions: RouteTraits(.learn, "Positions", tab: .learn, access: .anyone)
        case .legendPosition: RouteTraits(.learn, "Position", tab: .learn, access: .anyone)
        case .legendsGuide, .openingsGuide: RouteTraits(.learn, "Guide", tab: .learn, access: .anyone)
        case .openings, .openingsFamily: RouteTraits(.learn, "Openings", tab: .learn, access: .anyone)
        case .opening: RouteTraits(.learn, "Opening", tab: .learn, access: .anyone)
        case .openingDrill: .immersive(.learn, "Opening Drill", tab: .learn, access: .anyone)
        case .lesson: .immersive(.learn, "Lesson", tab: .learn, access: .member)
        case .lessonComplete: RouteTraits(.learn, "Lesson", tab: .learn, access: .member)
        case .search: RouteTraits(.learn, "Search", access: .anyone)

        case .games: .root(.review, .review)
        case .review: .immersive(.review, "Review", tab: .review, access: .member, swipeBack: true)
        case .reviewComplete: .immersive(.review, "Review", tab: .review, access: .member, swipeBack: true)
        case .reviewShare: .immersive(.review, "Share Analysis", tab: .review, access: .member, swipeBack: true)
        case .legendCompare: .immersive(.review, "Compare", tab: .review, access: .member, swipeBack: true)
        case .practice: .immersive(.review, "Practice", tab: .review, access: .member)

        case .coach(let link):
            if link.gameRef == nil {
                .immersive(.coach, "Coach", tab: .home, access: .member, swipeBack: true)
            } else {
                .immersive(.coach, "Coach", tab: .review, access: .member, swipeBack: true)
            }

        case .profile: RouteTraits(.profile, "Profile")
        case .player, .playerRef: RouteTraits(.profile, "Player", access: .anyone)
        case .profileEdit: RouteTraits(.profile, "Edit Profile")
        case .report: RouteTraits(.profile, "Report", access: .anyone, presentation: .sheet, topBar: .none)

        case .account: RouteTraits(.settings, "Account", presentation: .sheet, topBar: .none)
        case .settings(let section): RouteTraits(.settings, section?.title ?? "Settings")
        case .blockedPlayers: RouteTraits(.settings, "Blocked Players")
        case .privacyChoices: RouteTraits(.settings, "Privacy", access: .anyone, presentation: .sheet, topBar: .none)
        case .help: RouteTraits(.settings, "Help", access: .anyone)
        case .contact: RouteTraits(.settings, "Contact", access: .anyone)
        case .howWeGrade: RouteTraits(.settings, "How We Grade", access: .anyone)
        case .legal(let page): RouteTraits(.settings, page.title, access: .anyone)
        case .maintenance: .cover(.settings, "Maintenance")
        case .updateRequired: .cover(.settings, "Update")
        case .notFound: RouteTraits(.settings, "Not Found", access: .anyone)
        case .notificationPrompt: RouteTraits(.settings, "Notifications", presentation: .sheet, topBar: .none)
        case .offline: RouteTraits(.settings, "Offline", access: .anyone, presentation: .sheet, topBar: .none)

        case .membership: RouteTraits(.membership, "Membership")
        case .paywall: .cover(.membership, "Membership")

        case .signIn: .cover(.auth, "Sign In")
        case .signUp: .cover(.auth, "Sign Up")
        case .resetPassword: .cover(.auth, "Reset Password")
        case .onboarding: RouteTraits(.auth, "Welcome", presentation: .fullScreen, topBar: .none, hidesTabBar: true, allowsSwipeBack: false)
        case .lichessCallback: RouteTraits(.settings, "Connected Accounts")
        }
    }
}

extension RouteTraits {
    fileprivate static func cover(_ feature: AppFeature, _ title: String) -> RouteTraits {
        RouteTraits(feature, title, access: .anyone, presentation: .fullScreen, topBar: .none, hidesTabBar: true)
    }
}

extension SettingsSection {
    public var title: String {
        switch self {
        case .board: "Board"
        case .pieces: "Pieces"
        case .sounds: "Sounds"
        case .training: "Training"
        case .appearance: "Appearance"
        case .notifications: "Notifications"
        case .account: "Account"
        case .connected: "Connected Accounts"
        }
    }
}

extension LegalPage {
    public var title: String {
        switch self {
        case .privacy: "Privacy Policy"
        case .terms: "Terms of Service"
        case .cookies: "Cookie Policy"
        case .licenses: "Licences"
        }
    }
}

extension AppRoute {
    /// The route's name without any parameter, for analytics and test identifiers: "review", "trainSession".
    public var name: String {
        let label = String(describing: self)
        return String(label.prefix { $0 != "(" })
    }
}
