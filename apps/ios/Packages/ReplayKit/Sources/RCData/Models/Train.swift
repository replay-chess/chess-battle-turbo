import Foundation
import RCChess

// Training: `packages/contracts/src/http/train.ts`, docs/native/analysis/07. Every label is made by the server in the
// member's time zone.

/// When the next reviews are released.
public struct NextBatch: Codable, Hashable, Sendable {
    public var at: Date
    /// "08:00"
    public var atLabel: String
    public var count: Int
    public var whenLabel: String?
    public var dayStartHour: Int?
    public var dayKey: String?
    public var todayKey: String?
    public var todayEndsAt: Date?
}

/// `GET /api/train/today`
public struct TrainToday: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case regular = "default"
        case nothingDue = "nothingdue"
        case unknown
    }

    public struct Streak: Codable, Hashable, Sendable {
        public var current: Int
        public var best: Int
        public var week: [Bool]
        public var aria: String
    }

    public struct Step: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case bank, puzzles, lesson, review, `import`, unknown }
        public enum Status: String, UnknownDecodable { case due, next, done, unknown }
        public var kind: Kind
        public var title: String
        public var subtitle: String
        public var estMin: Int
        public var status: Status
        public var href: String
    }

    public struct Plan: Codable, Hashable, Sendable {
        public enum Basis: String, UnknownDecodable { case bank, games20, new, unknown }
        public struct Button: Codable, Hashable, Sendable {
            public enum Kind: String, UnknownDecodable {
                case start, `continue`, unknown
                case keepGoing = "keep_going"
            }
            public var kind: Kind
            public var label: String
            public var href: String?
        }

        @Lossy public var steps: [Step]
        public var done: Int
        public var total: Int
        public var basis: Basis
        public var cta: Button
        public var footnote: String
    }

    public struct DueCard: Codable, Hashable, Sendable, Identifiable {
        public var cardRef: String
        public var fen: String
        public var orient: Side
        public var lastMove: MoveSquares?
        public var themeLabel: String
        public var opponent: String
        public var moveNo: Int
        public var label: String
        public var id: String { cardRef }
    }

    public struct Due: Codable, Hashable, Sendable {
        /// What today's cap allows.
        public var shown: Int
        public var raw: Int
        public var capRemaining: Int
        public var cap: Int
        public var waitingLine: String?
        @Lossy public var preview: [DueCard]
    }

    public struct AllTraining: Codable, Hashable, Sendable {
        public struct Bank: Codable, Hashable, Sendable {
            public var due: Int
            public var total: Int
        }
        public struct Theme: Codable, Hashable, Sendable {
            public var key: String
            public var label: String
            public var pct: Int?
        }
        public struct Puzzles: Codable, Hashable, Sendable { public var themes: [Theme] }
        public struct Weakness: Codable, Hashable, Sendable {
            public var label: String
            public var inBank: Int
            public var href: String
        }

        public var bank: Bank
        public var puzzles: Puzzles
        public var weakness: Weakness?
    }

    public struct Mastery: Codable, Hashable, Sendable {
        public var key: String
        public var label: String
        public var pct: Int
    }

    public struct Link: Codable, Hashable, Sendable {
        public var href: String
        public var label: String
    }

    public struct Rating: Codable, Hashable, Sendable {
        public var value: Int
        public var provisional: Bool
    }

    public struct DayPrefs: Codable, Hashable, Sendable {
        public var timeZone: String
        public var dayStartHour: Int
        public var releaseHour: Int
    }

    public struct LessonRow: Codable, Hashable, Sendable {
        public var legendSlug: String
        public var legendShort: String
        public var done: Int
        public var total: Int
        public var nextSlug: String?
    }

    public struct OpeningLines: Codable, Hashable, Sendable {
        public var due: Int
        public var total: Int
        public var nextDueLabel: String?
    }

    public var serverNow: Date?
    /// The training day, "2026-12-24".
    public var dayKey: String
    public var weekdayLabel: String
    public var plannedMinutes: Int
    public var state: State
    public var streak: Streak
    public var plan: Plan
    public var due: Due
    public var nextBatch: NextBatch?
    public var allTraining: AllTraining
    public var mastery: [Mastery]
    public var keepGoing: Link?
    public var puzzleRating: Rating
    public var prefs: DayPrefs
    public var lessons: [LessonRow]?
    public var openingLines: OpeningLines?
}

// MARK: - The Mistake Bank

public enum MistakeJudgement: String, UnknownDecodable {
    case inaccuracy, mistake, miss, blunder, unknown
}

public struct BankRow: Codable, Hashable, Sendable, Identifiable {
    public var cardRef: String
    public var fen: String
    public var orient: Side
    public var lastMove: MoveSquares?
    public var theme: KeyLabel
    public var judgement: MistakeJudgement
    public var playedSan: String
    public var moveNo: Int
    public var opponent: String
    public var playedAtLabel: String
    @Known public var phase: GamePhase?
    @Known public var source: BankSource?
    /// 0 to 4 bars.
    public var mastery: Int
    public var isDue: Bool
    public var nextLabel: String?
    public var skippedToday: Bool
    public var occurrences: Int
    public var gameRef: String
    public var gamePly: Int?

    public var id: String { cardRef }
}

public struct Facet: Codable, Hashable, Sendable {
    public var key: String
    public var label: String
    public var n: Int
}

/// A lesson that fits the member's mistakes.
public struct LessonCard: Codable, Hashable, Sendable {
    public var slug: String
    public var title: String
    public var minutes: Int
    public var href: String
}

/// The first page of `GET /api/train/bank`.
public struct BankPage: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case empty, unknown
        case caughtUp = "caughtup"
        case regular = "default"
    }

    public struct Counts: Codable, Hashable, Sendable {
        public var due: Int
        public var dueRaw: Int
        public var all: Int
        public var capRemaining: Int
        public var cap: Int?
    }

    public struct Facets: Codable, Hashable, Sendable {
        public var theme: [Facet]
        public var phase: [Facet]
        public var source: [Facet]
    }

    public struct Upcoming: Codable, Hashable, Sendable {
        public var label: String
        public var n: Int
    }

    public struct EmptyLinks: Codable, Hashable, Sendable {
        public struct LastGame: Codable, Hashable, Sendable {
            public var gameRef: String
            public var opponent: String
            public var reviewed: Bool
        }
        public var lastGame: LastGame?
        public var hasLinkedAccount: Bool
    }

    /// What the big button does: `resume` a session of today, or build a `new` one.
    public struct Start: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case resume, new, unknown }
        public var kind: Kind
        /// `resume` only.
        public var ref: String?
        public var remaining: Int?
        public var total: Int?
        /// `new` only.
        public var n: Int?
    }

    public var serverNow: Date?
    public var state: State
    public var counts: Counts
    @Lossy public var rows: [BankRow]
    public var facets: Facets
    public var upcoming: [Upcoming]
    public var nextBatch: NextBatch?
    public var focusTheme: KeyLabel
    public var emptyCtas: EmptyLinks?
    public var lesson: LessonCard?
    public var start: Start?
}

/// A later page of `GET /api/train/bank`.
public struct BankNextPage: Codable, Hashable, Sendable {
    @Lossy public var rows: [BankRow]
}

extension APIResponse where Value == BankPage {
    /// True when the first page holds every card, so filters work on the device.
    public var isComplete: Bool { meta?["complete"]?.boolValue ?? false }
}

// MARK: - Sessions

public enum SessionKind: String, UnknownDecodable {
    case daily, bank, puzzles, weakness, practice, openings, unknown
}

public enum TrainItemKind: String, UnknownDecodable {
    case mistake, puzzle, unknown
    case reviewPosition = "review_position"
    case openingLine = "opening_line"
}

public enum TrainGrade: String, UnknownDecodable, CaseIterable {
    case again, hard, good, easy, unknown

    /// The four buttons, in order.
    public static let allCases: [TrainGrade] = [.again, .hard, .good, .easy]
}

public struct IntervalPreview: Codable, Hashable, Sendable {
    /// "4 days"
    public var label: String
    public var due: Date
    public var days: Double
}

/// What each grade would do to the schedule.
public struct GradePreviews: Codable, Hashable, Sendable {
    public var again: IntervalPreview
    public var hard: IntervalPreview
    public var good: IntervalPreview
    public var easy: IntervalPreview

    public subscript(_ grade: TrainGrade) -> IntervalPreview? {
        switch grade {
        case .again: again
        case .hard: hard
        case .good: good
        case .easy: easy
        case .unknown: nil
        }
    }
}

public struct TrainItem: Codable, Hashable, Sendable, Identifiable {
    public struct Context: Codable, Hashable, Sendable {
        public var gameRef: String
        public var gamePly: Int?
        public var gameLabel: String
        public var playedUci: String
        public var playedSan: String
        public var judgement: MistakeJudgement
        public var costText: String
    }

    public struct Text: Codable, Hashable, Sendable {
        public var hint: String
        public var stepHints: [String]?
        public var look: String?
        public var correct: String
        public var wrongGameMove: String?
        public var verified: Bool
    }

    /// "i3", and "i3b" for the second pass.
    public var itemId: String
    public var kind: TrainItemKind
    public var pass: Int
    public var cardRef: String?
    public var puzzleId: String?
    public var fen: String
    /// Moves played before the task, UCI.
    public var setup: [String]
    public var lastMove: MoveSquares?
    public var solution: [String]
    /// Other right first moves.
    public var accept: [String]
    public var orient: Side
    public var theme: KeyLabel
    public var rating: Int?
    public var sourceLabel: String
    public var context: Context?
    public var text: Text
    /// Nil = practice, the schedule does not change.
    public var preview: GradePreviews?
    public var previewAfterAgain: GradePreviews?
    public var cardReps: Int?
    public var mastery: Int?
    public var opening: OpeningDrill?

    public var id: String { itemId }
}

/// The member's puzzle rating (Glicko-2). It counts in fractions; show it rounded.
public struct PuzzleRatingState: Codable, Hashable, Sendable {
    public var value: Double
    public var rd: Double
    public var vol: Double
    public var provisional: Bool

    public init(value: Double, rd: Double, vol: Double, provisional: Bool) {
        self.value = value
        self.rd = rd
        self.vol = vol
        self.provisional = provisional
    }
}

public struct ThemeOption: Codable, Hashable, Sendable, Identifiable {
    public enum Group: String, UnknownDecodable {
        case recommended, tactics, material, mates, defence, special, endgames, unknown
    }
    public var key: String
    public var label: String
    public var group: Group
    public var pct: Int?
    public var attempts: Int
    public var available: Int
    public var recommended: Bool
    public var id: String { key }
}

public struct ThemeList: Codable, Hashable, Sendable {
    @Lossy public var options: [ThemeOption]
    public var rating: Int
}

/// A session to play. It never changes after it was built, so it can be played offline.
public struct TrainSession: Codable, Hashable, Sendable, Identifiable {
    public enum Status: String, UnknownDecodable { case active, completed, abandoned, unknown }
    public enum Empty: String, UnknownDecodable {
        case unknown
        case caughtUp = "caughtup"
        case capReached = "cap_reached"
        case nothingMatches = "nothing_matches"
    }

    public struct QueueLabel: Codable, Hashable, Sendable {
        public var itemId: String
        public var label: String
    }

    public struct Header: Codable, Hashable, Sendable {
        /// "Mistake Bank", "Puzzles", "Weakness drill", "Practice", "Opening lines"
        public var title: String
        public var solveStreak: Int
        public var rating: PuzzleRatingState?
    }

    /// The puzzle range had to grow to find enough.
    public struct Widened: Codable, Hashable, Sendable {
        public var from: Int
        public var to: Int
    }

    public var ref: String
    public var kind: SessionKind
    public var status: Status
    public var theme: KeyLabel?
    public var items: [TrainItem]
    public var resumeIndex: Int
    public var queueLabels: [QueueLabel]
    public var header: Header
    public var capRemaining: Int?
    public var countsTowardCap: Bool
    /// More items come from `extendSession` while the member plays.
    public var stream: Bool
    public var targetCount: Int?
    public var themes: [ThemeOption]?
    public var widened: Widened?
    /// Why there are no items.
    public var empty: Empty?

    public var id: String { ref }
}

public struct SessionExtension: Codable, Hashable, Sendable {
    public var items: [TrainItem]
    public var stream: Bool
}

public struct SessionSummary: Codable, Hashable, Sendable {
    public enum Variant: String, UnknownDecodable {
        case regular = "default"
        case perfect, unknown
    }

    public struct Stats: Codable, Hashable, Sendable {
        public var solved: Int
        public var total: Int
        public var firstTry: Int
        public var withHint: Int
        public var skipped: Int
    }

    public struct GradeCount: Codable, Hashable, Sendable {
        public var grade: TrainGrade
        public var n: Int
        public var intervalLabel: String
    }

    public struct Milestone: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case theme, perfect, streak, unknown }
        public var kind: Kind
        public var label: String
    }

    public struct Rating: Codable, Hashable, Sendable {
        public var value: Int
        public var delta: Int
    }

    public struct Next: Codable, Hashable, Sendable {
        public struct Puzzles: Codable, Hashable, Sendable {
            public var href: String
            public var note: String
        }
        public var puzzles: Puzzles
        public var lesson: LessonCard?
    }

    public var ref: String
    public var variant: Variant
    public var kind: SessionKind
    public var eyebrow: String
    public var title: String
    public var subtitle: String
    public var stats: Stats
    public var grades: [GradeCount]
    public var themes: [Facet]
    public var milestone: Milestone?
    public var rating: Rating?
    public var next: Next
    public var graded: Int
}

/// The body of `POST /api/train/sessions`.
public enum NewSession: Hashable, Sendable, Encodable {
    public struct Filter: Hashable, Sendable, Encodable {
        public var theme: String?
        public var phase: GamePhase?
        public var source: BankSource?

        public init(theme: String? = nil, phase: GamePhase? = nil, source: BankSource? = nil) {
            self.theme = theme
            self.phase = phase
            self.source = source
        }

        var isEmpty: Bool { theme == nil && phase == nil && source == nil }
    }

    /// Today's plan.
    case daily(source: SessionSource = .plan)
    /// Bank cards: everything due, a filter, some cards (1 to 20) or one game.
    case bank(source: SessionSource, filter: Filter? = nil, cards: [String]? = nil, game: String? = nil, practice: Bool = false)
    /// `count` nil = until the member stops.
    case puzzles(source: SessionSource, theme: String? = nil, count: Int? = nil)
    /// The same items again, without the schedule.
    case practice(from: String)
    /// `size` is 10 or 20.
    case weakness(pattern: String, size: Int, mix: Bool, source: SessionSource = .weakness)
    case openings(source: SessionSource)

    private enum Keys: String, CodingKey {
        case kind, source, filter, cardRefs, gameRef, practice, theme, count, fromSessionRef, pattern, size, mix
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .daily(let source):
            try c.encode("daily", forKey: .kind)
            try c.encode(source, forKey: .source)
        case .bank(let source, let filter, let cards, let game, let practice):
            try c.encode("bank", forKey: .kind)
            try c.encode(source, forKey: .source)
            if let filter, !filter.isEmpty { try c.encode(filter, forKey: .filter) }
            try c.encodeIfPresent(cards, forKey: .cardRefs)
            try c.encodeIfPresent(game, forKey: .gameRef)
            try c.encode(practice, forKey: .practice)
        case .puzzles(let source, let theme, let count):
            try c.encode("puzzles", forKey: .kind)
            try c.encode(source, forKey: .source)
            try c.encodeIfPresent(theme, forKey: .theme)
            try c.encodeIfPresent(count, forKey: .count)
        case .practice(let ref):
            try c.encode("practice", forKey: .kind)
            try c.encode(ref, forKey: .fromSessionRef)
        case .weakness(let pattern, let size, let mix, let source):
            try c.encode("weakness", forKey: .kind)
            try c.encode(source, forKey: .source)
            try c.encode(pattern, forKey: .pattern)
            try c.encode(size, forKey: .size)
            try c.encode(mix, forKey: .mix)
        case .openings(let source):
            try c.encode("openings", forKey: .kind)
            try c.encode(source, forKey: .source)
        }
    }

    /// What a link asks for. Nil for `resume`, which reads a session, and for the theme picker.
    public init?(_ link: TrainSessionLink) {
        switch link {
        case .resume: return nil
        case .daily: self = .daily()
        case .due(let source): self = .bank(source: source)
        case .cards(let refs, let source): self = .bank(source: source, cards: refs)
        case .game(let ref, let source): self = .bank(source: source, game: ref)
        case .filter(let theme, let phase, let source, let practice, let from):
            self = .bank(source: from, filter: Filter(theme: theme, phase: phase, source: source), practice: practice)
        case .puzzles(let theme, let count, let picker, let source):
            if picker { return nil }
            self = .puzzles(source: source, theme: theme, count: count)
        }
    }
}

public enum SessionEndReason: String, Codable, Hashable, Sendable { case done, user, timeout }

// MARK: - Attempts

/// One graded answer (docs/native/analysis/07 §9.1). Put it into the outbox; never send it by hand.
public struct TrainAttempt: Codable, Hashable, Sendable {
    /// Lower case.
    public var clientAttemptId: String
    public var sessionRef: String?
    public var itemId: String?
    public var cardRef: String?
    public var puzzleId: String?
    public var kind: TrainItemKind
    public var solved: Bool
    public var firstTry: Bool
    public var hintsUsed: Int
    public var wrongMovesUci: [String]
    public var solutionShown: Bool
    public var timeMs: Int
    public var grade: TrainGrade?
    public var suggestedGrade: TrainGrade
    public var cardReps: Int?
    public var reviewedAt: Date
    /// Set by the outbox when it is older than 14 days.
    public var stale: Bool?

    public init(
        clientAttemptId: UUID = UUID(), sessionRef: String?, item: TrainItem, solved: Bool, firstTry: Bool, hintsUsed: Int,
        wrongMoves: [String], solutionShown: Bool, timeMs: Int, grade: TrainGrade?, suggestedGrade: TrainGrade, reviewedAt: Date
    ) {
        self.clientAttemptId = clientAttemptId.uuidString.lowercased()
        self.sessionRef = sessionRef
        itemId = item.itemId
        cardRef = item.cardRef
        puzzleId = item.puzzleId
        kind = item.kind
        self.solved = solved
        self.firstTry = firstTry
        self.hintsUsed = min(max(hintsUsed, 0), 2)
        wrongMovesUci = wrongMoves.prefix(10).map { $0.lowercased() }
        self.solutionShown = solutionShown
        self.timeMs = min(max(timeMs, 0), 3_600_000)
        self.grade = grade
        self.suggestedGrade = suggestedGrade
        cardReps = item.cardReps
        self.reviewedAt = reviewedAt
    }

    private enum CodingKeys: String, CodingKey {
        case clientAttemptId, sessionRef, itemId, cardRef, puzzleId, kind, solved, firstTry, hintsUsed, wrongMovesUci,
            solutionShown, timeMs, grade, suggestedGrade, cardReps, reviewedAt, stale
    }

    /// The server wants every nullable field to be there.
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(clientAttemptId, forKey: .clientAttemptId)
        try c.encode(sessionRef, forKey: .sessionRef)
        try c.encode(itemId, forKey: .itemId)
        try c.encode(cardRef, forKey: .cardRef)
        try c.encode(puzzleId, forKey: .puzzleId)
        try c.encode(kind, forKey: .kind)
        try c.encode(solved, forKey: .solved)
        try c.encode(firstTry, forKey: .firstTry)
        try c.encode(hintsUsed, forKey: .hintsUsed)
        try c.encode(wrongMovesUci, forKey: .wrongMovesUci)
        try c.encode(solutionShown, forKey: .solutionShown)
        try c.encode(timeMs, forKey: .timeMs)
        try c.encode(grade, forKey: .grade)
        try c.encode(suggestedGrade, forKey: .suggestedGrade)
        try c.encode(cardReps, forKey: .cardReps)
        try c.encode(reviewedAt, forKey: .reviewedAt)
        try c.encodeIfPresent(stale, forKey: .stale)
    }
}

extension OutboxEntry {
    public init(_ attempt: TrainAttempt) throws {
        self.init(id: attempt.clientAttemptId, reviewedAt: attempt.reviewedAt, attempt: try JSONValue(encoding: attempt))
    }
}

public struct AttemptResult: Codable, Hashable, Sendable {
    /// Every one of them is final.
    public enum Status: String, UnknownDecodable { case ok, duplicate, conflict, rejected, unknown }
    public enum Reason: String, UnknownDecodable {
        case unknown
        case tooOld = "too_old"
        case notFound = "not_found"
        case badItem = "bad_item"
    }

    public struct Card: Codable, Hashable, Sendable {
        public var ref: String
        public var due: Date
        public var dueLabel: String
        public var mastery: Int
        public var reps: Int
        /// False = practice, only logged.
        public var scheduled: Bool
        public var requeued: Bool
    }

    public struct Rating: Codable, Hashable, Sendable {
        public var value: Int
        public var delta: Int
        public var provisional: Bool
    }

    public struct Theme: Codable, Hashable, Sendable {
        public var key: String
        public var pct: Int?
        /// 50, 70 or 90, once.
        public var milestone: Int?
    }

    public var clientAttemptId: String
    public var status: Status
    public var reason: Reason?
    public var card: Card?
    public var rating: Rating?
    public var solveStreak: Int?
    public var dayStreak: Int?
    public var theme: Theme?
}

/// The answer of `POST /api/train/attempts`.
public struct AttemptResults: Codable, Hashable, Sendable {
    public var results: [AttemptResult]
    public var capRemaining: Int
    /// Bit i = step i of today's plan is done.
    public var planDone: Int
    public var bankDue: Int
    public var rating: PuzzleRatingState?
}

extension OutboxReceipt {
    /// The typed answer.
    public var results: AttemptResults? { try? data.decode(AttemptResults.self) }
}

public struct CardSkipped: Codable, Hashable, Sendable {
    public var suspendedUntil: Date
    public var label: String
}

public struct TrainPrefs: Codable, Hashable, Sendable {
    public var timeZone: String
    public var dayStartHour: Int
    public var releaseHour: Int
    public var bankDailyCap: Int
    public var newPerDay: Int
    public var autoGrade: Bool
}

/// The body of `PATCH /api/train/prefs`: only what changes.
public struct TrainPrefsPatch: Codable, Hashable, Sendable {
    public var timeZone: String?
    public var dayStartHour: Int?
    public var releaseHour: Int?
    public var bankDailyCap: Int?
    public var newPerDay: Int?
    public var autoGrade: Bool?

    public init(
        timeZone: String? = nil, dayStartHour: Int? = nil, releaseHour: Int? = nil, bankDailyCap: Int? = nil,
        newPerDay: Int? = nil, autoGrade: Bool? = nil
    ) {
        self.timeZone = timeZone
        self.dayStartHour = dayStartHour
        self.releaseHour = releaseHour
        self.bankDailyCap = bankDailyCap
        self.newPerDay = newPerDay
        self.autoGrade = autoGrade
    }
}

// MARK: - Endpoints

let trainCaches = ["/api/train/today", "/api/train/bank", "/api/train/themes", "/api/home", "/api/me/badges"]

extension APIRequest where Value == TrainToday {
    public static func trainToday() -> Self {
        Self(.get, "/api/train/today", access: .member, cache: .maxAge(.seconds(30)), keepsCopy: true)
    }
}

extension BankLink {
    fileprivate var apiQuery: [(name: String, value: String)] {
        [("view", (view ?? .all).rawValue)].with("theme", theme).with("phase", phase?.rawValue).with("source", source?.rawValue)
    }
}

extension APIRequest where Value == BankPage {
    /// The first page. An offline copy is kept without a filter only.
    public static func bank(_ link: BankLink = BankLink()) -> Self {
        Self(
            .get, "/api/train/bank", query: link.apiQuery, access: .member, cache: .maxAge(.seconds(60)),
            keepsCopy: link.theme == nil && link.phase == nil && link.source == nil)
    }
}

extension APIRequest where Value == BankNextPage {
    public static func bankNext(_ link: BankLink, cursor: String) -> Self {
        Self(.get, "/api/train/bank", query: link.apiQuery.with("cursor", cursor), access: .member)
    }
}

extension APIRequest where Value == ThemeList {
    public static func themes() -> Self { Self(.get, "/api/train/themes", access: .member, cache: .maxAge(.seconds(600)), keepsCopy: true) }
}

extension APIRequest where Value == TrainSession {
    /// Creates a session: never call it ahead of time.
    public static func createSession(_ session: NewSession, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/train/sessions", body: session, access: .member, idempotencyKey: key, cache: .none, invalidates: trainCaches)
    }

    public static func session(_ ref: String) -> Self {
        Self(.get, "/api/train/sessions/\(ref.pathSegment)", query: [("include", "items")], access: .member, cache: .revalidate, keepsCopy: true)
    }
}

extension APIRequest where Value == SessionSummary {
    public static func sessionSummary(_ ref: String) -> Self {
        Self(.get, "/api/train/sessions/\(ref.pathSegment)", query: [("include", "summary")], access: .member, cache: .revalidate, keepsCopy: true)
    }

    public static func endSession(_ ref: String, _ reason: SessionEndReason) -> Self {
        Self(
            .post, "/api/train/sessions/\(ref.pathSegment)/end", body: ["reason": reason], access: .member, cache: .none,
            invalidates: trainCaches + ["/api/train/sessions/\(ref.pathSegment)"])
    }
}

extension APIRequest where Value == SessionExtension {
    /// `after` is the last item's id, never one of a second pass.
    public static func extendSession(_ ref: String, after itemID: String) -> Self {
        Self(.post, "/api/train/sessions/\(ref.pathSegment)/extend", body: ["after": itemID], access: .member, cache: .none)
    }
}

extension APIRequest where Value == JSONValue {
    /// Used by the outbox only.
    static func sendAttempts(_ attempts: [JSONValue]) -> Self {
        Self(
            .post, "/api/train/attempts", body: ["attempts": attempts], access: .member, cache: .none,
            invalidates: trainCaches + ["/api/train/weakness"])
    }
}

extension APIRequest where Value == CardSkipped {
    /// Hides a card until tomorrow. Safe to repeat.
    public static func skipCard(_ ref: String, session: String?) -> Self {
        Self(
            .post, "/api/train/cards/\(ref.pathSegment)/skip", body: SkipCardBody(sessionRef: session.map(JSONValue.string) ?? .null),
            access: .member, cache: .none, invalidates: trainCaches)
    }
}

extension APIRequest where Value == NoContent {
    /// Takes a card out of the bank. Safe to repeat.
    public static func removeCard(_ ref: String) -> Self {
        Self(.delete, "/api/train/cards/\(ref.pathSegment)", access: .member, cache: .none, invalidates: trainCaches)
    }
}

extension APIRequest where Value == TrainPrefs {
    public static func trainPrefs() -> Self { Self(.get, "/api/train/prefs", access: .member, keepsCopy: true) }

    public static func updateTrainPrefs(_ patch: TrainPrefsPatch) -> Self {
        Self(.patch, "/api/train/prefs", body: patch, access: .member, cache: .none, invalidates: trainCaches + ["/api/train/prefs"])
    }
}

// MARK: - Bodies

private struct SkipCardBody: Encodable {
    var sessionRef: JSONValue
}
