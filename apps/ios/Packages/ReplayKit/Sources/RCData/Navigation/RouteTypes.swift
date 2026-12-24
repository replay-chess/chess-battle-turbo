import Foundation

// The parameters of `AppRoute`. Each mirrors the query of one web page; a value the page would ignore is nil.

/// `/play?…` (`apps/web/features/play/hub/hub-state.ts`).
public struct PlayHubLink: Hashable, Sendable {
    public var tab: PlayTab?
    /// A legend position's slug.
    public var position: String?
    /// An opening's slug, for "Play This Opening".
    public var opening: String?
    public var timeControl: TimeControl?
    public var color: ColorChoice?
    public var strength: BotStrength?
    public var friendStart: FriendStart?
    public var friendRated: Bool?
    public var onlinePosition: OnlinePosition?
    /// A username, lower case, without "@".
    public var opponent: String?

    public init(
        tab: PlayTab? = nil, position: String? = nil, opening: String? = nil, timeControl: TimeControl? = nil,
        color: ColorChoice? = nil, strength: BotStrength? = nil, friendStart: FriendStart? = nil, friendRated: Bool? = nil,
        onlinePosition: OnlinePosition? = nil, opponent: String? = nil
    ) {
        self.tab = tab
        self.position = position
        self.opening = opening
        self.timeControl = timeControl
        self.color = color
        self.strength = strength
        self.friendStart = friendStart
        self.friendRated = friendRated
        self.onlinePosition = onlinePosition
        self.opponent = opponent
    }
}

/// `/play/online?tc=&pos=&color=`. Opening it starts a search.
public struct QueueLink: Hashable, Sendable {
    public var timeControl: TimeControl
    public var position: OnlinePosition
    public var color: ColorChoice

    public init(timeControl: TimeControl, position: OnlinePosition = .legend, color: ColorChoice = .random) {
        self.timeControl = timeControl
        self.position = position
        self.color = color
    }
}

/// Where a legend game was started from (`LEGEND_ENTRIES`), for the create call.
public enum LegendEntry: String, CaseIterable, Codable, Hashable, Sendable {
    case catalogue, detail, legend, next, home, onboarding, lesson, playhub
}

/// Where a lesson was opened from; it decides the "next" button on its last page.
public enum LessonSource: String, CaseIterable, Codable, Hashable, Sendable {
    case legend, guide, train, plan, home, summary, bank, weakness
}

public enum TournamentListTab: String, CaseIterable, Codable, Hashable, Sendable {
    case live, upcoming, finished
}

public enum TournamentView: String, CaseIterable, Codable, Hashable, Sendable {
    case standings, board
}

public enum GamePhase: String, CaseIterable, Codable, Hashable, Sendable {
    case opening, middlegame, endgame
}

/// Whose mistake a bank card is: the member's own, or a chance missed after the opponent's.
public enum BankSource: String, CaseIterable, Codable, Hashable, Sendable {
    case own, missed
}

/// The Mistake Bank's list: `/train/bank?view=&theme=&phase=&source=`.
public struct BankLink: Hashable, Sendable {
    public enum View: String, CaseIterable, Hashable, Sendable { case due, all }

    public var view: View?
    public var theme: String?
    public var phase: GamePhase?
    public var source: BankSource?

    public init(view: View? = nil, theme: String? = nil, phase: GamePhase? = nil, source: BankSource? = nil) {
        self.view = view
        self.theme = theme
        self.phase = phase
        self.source = source
    }
}

/// Where a session was started from (`SessionSource`), for the create call and for analytics.
public enum SessionSource: String, CaseIterable, Codable, Hashable, Sendable {
    case hub, plan, bank, summary, nav, home, picker, deeplink, weakness
    case reviewComplete = "review_complete"
    case solveOne = "solve_one"
}

/// What the runner must create or resume (`apps/web/features/train/session-spec.ts`). Opening one of these creates a
/// session: never open it ahead of time.
public enum TrainSessionLink: Hashable, Sendable {
    /// An existing session's ref.
    case resume(String)
    /// Today's plan.
    case daily
    /// Everything that is due.
    case due(source: SessionSource = .hub)
    /// Exactly these cards, 1 to 20 item keys.
    case cards([String], source: SessionSource = .bank)
    /// The saved moments of one game.
    case game(String, source: SessionSource = .reviewComplete)
    /// The bank list's filter. `practice` = without any effect on the schedule.
    case filter(theme: String? = nil, phase: GamePhase? = nil, source: BankSource? = nil, practice: Bool = false, from: SessionSource = .bank)
    /// Puzzles: a theme, a number (nil = until the member stops), or the theme picker first.
    case puzzles(theme: String? = nil, count: Int? = nil, picker: Bool = false, source: SessionSource = .nav)
}

/// `/games?…`: My Games, the root of the Review tab (`apps/web/features/games/model/filter.ts`).
public struct GamesFilter: Hashable, Sendable {
    public enum Result: String, CaseIterable, Hashable, Sendable { case win, loss, draw }
    public enum Speed: String, CaseIterable, Hashable, Sendable { case bullet, blitz, rapid, classical }
    public enum Source: String, CaseIterable, Hashable, Sendable { case replay, chesscom, lichess }

    /// 2 to 40 characters.
    public var search: String?
    public var results: Set<Result>
    public var speeds: Set<Speed>
    public var momentsOnly: Bool
    public var source: Source?
    /// One arena's games.
    public var tournament: String?

    public init(
        search: String? = nil, results: Set<Result> = [], speeds: Set<Speed> = [], momentsOnly: Bool = false,
        source: Source? = nil, tournament: String? = nil
    ) {
        self.search = search
        self.results = results
        self.speeds = speeds
        self.momentsOnly = momentsOnly
        self.source = source
        self.tournament = tournament
    }

    public var isEmpty: Bool { self == GamesFilter() }
}

/// `/review/{ref}?tab=&ply=&m=&from=`
public struct ReviewLink: Hashable, Sendable {
    public enum Tab: String, CaseIterable, Hashable, Sendable { case coach, moves }
    public enum Source: String, CaseIterable, Hashable, Sendable {
        case archive, home
        case gameOver = "game_over"
    }

    public var ref: String
    public var tab: Tab?
    /// The move on the board; -1 = the start position.
    public var ply: Int?
    /// The key moment to open, from 0 (the link's `m` counts from 1).
    public var moment: Int?
    public var from: Source?

    public init(ref: String, tab: Tab? = nil, ply: Int? = nil, moment: Int? = nil, from: Source? = nil) {
        self.ref = ref
        self.tab = tab
        self.ply = ply
        self.moment = moment
        self.from = from
    }
}

public enum LegendCompareTab: String, CaseIterable, Hashable, Sendable {
    case explanation, practice
    case yourMoves = "your_moves"
    case legendMoves = "legend_moves"
}

/// `/review/{ref}/coach?…` or, without a game, `/coach?…` (`apps/web/lib/coach/links.ts`).
public struct CoachLink: Hashable, Sendable {
    public enum Source: String, CaseIterable, Hashable, Sendable {
        case moment, summary, complete, bank, palette, shortcut, compare
        case phoneTopBar = "phone_topbar"
    }

    /// Longest question a link carries; longer text is cut.
    public static let maxQuestion = 500

    /// Nil = the general conversation.
    public var gameRef: String?
    /// The board shows the position before this ply.
    public var ply: Int?
    /// Open on the explanation of the move at `ply`.
    public var explain: Bool
    public var question: String?
    public var from: Source?

    public init(gameRef: String? = nil, ply: Int? = nil, explain: Bool = false, question: String? = nil, from: Source? = nil) {
        self.gameRef = gameRef
        self.ply = ply
        self.explain = explain
        self.question = question
        self.from = from
    }
}

/// `/practice?…`: play a position on against the engine.
public enum PracticeStart: Hashable, Sendable {
    /// A finished game of the member, at the position before a ply (nil = the game's end).
    case game(ref: String, ply: Int?)
    /// A legend position's ref.
    case position(String)
    case fen(String)
}

public enum ProfileTab: String, CaseIterable, Hashable, Sendable {
    case overview, games, stats, milestones
}

/// What the report sheet is about (ARCHITECTURE R35). The sheet asks for the reason and a note and sends it.
///
///     navigator.present(.report(.coachAnswer(ref: message.ref)))
public enum ReportTarget: Hashable, Sendable {
    /// `ref` is the person's reference id; `username` lets the sheet offer "Block" afterwards.
    case player(ref: String, name: String, username: String? = nil)
    /// What a player did in one game.
    case game(ref: String, playerRef: String, name: String, username: String? = nil)
    /// A tournament made by a player: its host is reported, with the tournament's name in the note.
    case tournament(name: String, hostRef: String, hostName: String)
    /// An answer of the AI coach, by its message ref.
    case coachAnswer(ref: String)
    /// A shared position, by its code.
    case sharedPosition(code: String)
    /// A Mistake Bank card, by its `cardRef`. Members only.
    case mistake(ref: String, fen: String)
    /// Members only.
    case puzzle(id: String, fen: String)
}

public enum SettingsSection: String, CaseIterable, Hashable, Sendable {
    case board, pieces, sounds, training, appearance, notifications, account, connected
}

public enum LegalPage: String, CaseIterable, Hashable, Sendable {
    case privacy, terms, cookies, licenses
}

/// Why the paywall shows (`details.reason` of a 402).
public enum PaywallReason: String, CaseIterable, Codable, Hashable, Sendable {
    case trialAvailable = "trial_available"
    case trialUsed = "trial_used"
    case expired
    case paymentFailed = "payment_failed"
    case paused

    /// No reason, or one this build does not know, shows the trial offer, as the web does.
    public init(serverReason: String?) {
        self = serverReason.flatMap(Self.init(rawValue:)) ?? .trialAvailable
    }
}

/// What the person tried to use, for the paywall's first line.
public enum PaywallContext: String, CaseIterable, Hashable, Sendable {
    case coaching, tournaments
}

/// What the person did when the question about notifications came up (`docs/native/analysis/11` §7.3).
public enum NotificationPromptEntry: String, CaseIterable, Hashable, Sendable {
    /// Finished a review, or put a mistake into the bank: asked once on this device.
    case reviewComplete = "review_complete"
    case bankAdd = "bank_add"
    /// Sent a challenge: asked as long as the system's question is open.
    case challenge
    /// Pressed the button in Settings: always.
    case settings
}
