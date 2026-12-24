import Foundation
import RCData

/// The rules of the set-up without any view: `apps/web/lib/onboarding/*.ts` and docs/native/analysis/11 §3.
enum OnboardingRules {
    /// The first screen for this person. Members have nothing left to do on the plan step.
    static func start(for me: Me) -> OnboardingStep {
        let stored = me.onboarding?.step ?? .welcome
        let linked = me.accounts ?? []
        if me.entitlement.member, [.plan, .activating, .done].contains(stored) { return .done }
        switch stored {
        case .welcome, .unknown: return .welcome
        case .link: return linked.isEmpty ? .link : .level
        case .confirm:
            if linked.contains(where: { $0.provider == .lichess }) { return .confirm }
            return linked.isEmpty ? .link : .level
        case .level, .goals: return stored
        // A purchase that is still on its way comes in through the store, wherever the person is by then.
        case .plan, .activating, .done: return .plan
        }
    }

    /// What "Welcome" calls the person: a linked name, the first name, or the first part of the address.
    static func displayName(_ me: Me) -> String {
        let linked = me.accounts?.first?.username
        let first = me.user.name == "Anonymous User" ? nil : me.user.name.split(whereSeparator: \.isWhitespace).first.map(String.init)
        let address = me.user.email.split(separator: "@").first?.split(separator: "+").first.map(String.init)
        for candidate in [linked, first, address] {
            let clean = String((candidate ?? "").unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) && !"<>".unicodeScalars.contains($0) })
                .trimmingCharacters(in: .whitespaces)
            if !clean.isEmpty { return String(clean.prefix(40)) }
        }
        return "there"
    }

    /// The Chess.com name as it was meant: without spaces around it and without a leading "@". Nil when it cannot be one.
    static func username(_ typed: String) -> String? {
        var name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.hasPrefix("@") { name.removeFirst() }
        return name.wholeMatch(of: /[A-Za-z0-9_-]{3,25}/) == nil ? nil : name
    }
}

extension OnboardingStep {
    /// "Step 2 of 4 · Level"
    var label: String {
        switch self {
        case .welcome, .unknown: "Welcome"
        case .link, .confirm: "Step 1 of 4 · Accounts"
        case .level: "Step 2 of 4 · Level"
        case .goals: "Step 3 of 4 · Goals"
        case .plan, .activating: "Step 4 of 4 · Plan"
        case .done: "All set"
        }
    }

    /// How many of the four parts are full.
    var part: Int {
        switch self {
        case .welcome, .unknown: 0
        case .link, .confirm: 1
        case .level: 2
        case .goals: 3
        case .plan, .activating, .done: 4
        }
    }
}

// MARK: - Level

/// The level that a linked account speaks for.
struct BandSuggestion: Hashable {
    var band: RatingBand
    /// "chesscom:rapid"
    var source: String
    var initialRating: Int
    var provider: ChessProvider
    var pool: TimeClass
    /// The number on the other site.
    var shownRating: Int

    /// The pool with the most games, best with ten or more; on a tie rapid, blitz, bullet, daily, classical. Lichess numbers
    /// are higher than Chess.com's for the same strength.
    init?(_ ratings: AccountRatings, provider: ChessProvider) {
        let order: [TimeClass] = [.rapid, .blitz, .bullet, .daily, .classical].filter { provider == .lichess || $0 != .classical }
        func games(_ pool: TimeClass) -> Int { ratings[pool]?.games ?? 0 }
        let enough = order.filter { games($0) >= 10 }
        let pools = enough.isEmpty ? order.filter { games($0) > 0 } : enough
        guard var best = pools.first else { return nil }
        for pool in pools.dropFirst() where games(pool) > games(best) { best = pool }
        guard let shown = ratings[best]?.rating else { return nil }
        var rating = shown
        if provider == .lichess {
            switch best {
            case .bullet: rating -= 50
            case .blitz, .rapid, .classical: rating -= 100
            default: break
            }
        }
        band = switch rating {
        case ..<800: .under800
        case ..<1200: .r800to1200
        case ..<1600: .r1200to1600
        case ..<2000: .r1600to2000
        default: .r2000plus
        }
        source = "\(provider.rawValue):\(best.rawValue)"
        initialRating = min(2400, max(400, rating))
        self.provider = provider
        pool = best
        shownRating = shown
    }
}

extension RatingBand {
    static let offered: [RatingBand] = [.newToChess, .under800, .r800to1200, .r1200to1600, .r1600to2000, .r2000plus]

    var title: String {
        switch self {
        case .newToChess: "New to chess"
        case .under800: "Under 800"
        case .r800to1200, .unknown: "800–1200"
        case .r1200to1600: "1200–1600"
        case .r1600to2000: "1600–2000"
        case .r2000plus: "2000+"
        }
    }

    /// The rating of somebody who picked the level by hand.
    var midpoint: Int {
        switch self {
        case .newToChess: 400
        case .under800: 700
        case .r800to1200, .unknown: 1000
        case .r1200to1600: 1400
        case .r1600to2000: 1800
        case .r2000plus: 2100
        }
    }

    /// A puzzle of this level (`apps/web/lib/onboarding/sample-puzzles.ts`). None for somebody who is new.
    var samplePuzzle: String? {
        switch self {
        case .newToChess: nil
        case .under800: "1r3rk1/pb3pp1/3b3p/2p5/3P2n1/3Q1N2/6PP/R3R1NK b - - 0 26"
        case .r800to1200, .unknown: "r3k2r/1p3p2/1np2pb1/p2p3p/3P1b1P/2NBP1P1/PP1K1P2/R6R w kq - 0 16"
        case .r1200to1600: "8/6R1/6p1/8/5Pk1/1P4Pp/1r5P/6K1 b - - 4 31"
        case .r1600to2000: "4r1k1/1pp3p1/1p3p1p/1P2p3/2PnR2N/3P4/r4PPP/4R1K1 w - - 0 21"
        case .r2000plus: "r1b1qr1k/pp2b1p1/4Qn1p/4Np2/2BPnB2/4P3/PP3PPP/R4RK1 w - - 2 16"
        }
    }
}

extension ChessProvider {
    var siteName: String { self == .lichess ? "Lichess" : "Chess.com" }
}

extension TimeClass {
    var title: String {
        switch self {
        case .bullet: "Bullet"
        case .blitz: "Blitz"
        case .rapid: "Rapid"
        case .classical: "Classical"
        case .daily: "Daily"
        case .untimed, .unknown: "Games"
        }
    }
}

// MARK: - Goals

extension OnboardingGoal {
    static let offered: [OnboardingGoal] = [.stopBlundering, .learnOpenings, .improveEndgames, .studyLegends, .playFriends]
    static let first: Set<OnboardingGoal> = [.stopBlundering, .studyLegends]

    var title: String {
        switch self {
        case .stopBlundering, .unknown: "Stop blundering"
        case .learnOpenings: "Learn openings"
        case .improveEndgames: "Improve endgames"
        case .studyLegends: "Study legends"
        case .playFriends: "Play friends"
        }
    }
}

/// "Your Day": how the minutes fall on the goals (`apps/web/lib/onboarding/day-preview.ts`).
struct SampleDay: Hashable {
    struct Row: Hashable, Identifiable {
        var goal: OnboardingGoal
        var title: String
        var note: String
        /// Nil: any time.
        var minutes: Int?
        var id: OnboardingGoal { goal }
    }

    let rows: [Row]
    /// The sum of the rows; more than the wish when every row is down to one minute.
    let total: Int

    init(_ goals: Set<OnboardingGoal>, minutes: Int) {
        let chosen = OnboardingGoal.offered.filter(goals.contains)
        let timed = chosen.filter { $0 != .playFriends }
        let parts = Self.split(minutes, by: timed.map(Self.weight))
        rows = chosen.map { goal in
            let words = Self.words(goal)
            return Row(goal: goal, title: words.title, note: words.note, minutes: timed.firstIndex(of: goal).map { parts[$0] })
        }
        total = parts.isEmpty ? minutes : parts.reduce(0, +)
    }

    /// Every part has at least a minute; what rounding leaves over goes to, or comes from, the heaviest one.
    static func split(_ total: Int, by weights: [Double]) -> [Int] {
        guard !weights.isEmpty else { return [] }
        let sum = weights.reduce(0, +)
        var parts = weights.map { max(1, Int((Double(total) * $0 / sum).rounded())) }
        let order = weights.indices.sorted { weights[$0] == weights[$1] ? $0 < $1 : weights[$0] > weights[$1] }
        while parts.reduce(0, +) < total { parts[order[0]] += 1 }
        while parts.reduce(0, +) > total, let part = order.first(where: { parts[$0] > 1 }) { parts[part] -= 1 }
        return parts
    }

    private static func weight(_ goal: OnboardingGoal) -> Double {
        switch goal {
        case .stopBlundering: 0.45
        case .studyLegends: 0.3
        default: 0.25
        }
    }

    private static func words(_ goal: OnboardingGoal) -> (title: String, note: String) {
        switch goal {
        case .stopBlundering, .unknown: ("Mistake Bank review", "Positions from your own games")
        case .learnOpenings: ("Opening line", "One line you actually play")
        case .improveEndgames: ("Endgame drill", "King and pawn technique")
        case .studyLegends: ("Legend position", "Play a famous moment")
        case .playFriends: ("Challenge a friend", "Send a link from any position")
        }
    }
}
