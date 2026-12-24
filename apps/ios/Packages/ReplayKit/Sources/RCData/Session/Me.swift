import Foundation

/// `GET /api/me`: the signed-in person. `packages/contracts/src/http/me.ts`.
public struct Me: Codable, Hashable, Sendable {
    public var user: MeUser
    public var entitlement: Entitlement
    /// Feature flags. The server enforces them too (404).
    public var flags: [String: Bool]
    public var buildId: String
    public var onboarding: OnboardingState?
    public var accounts: [MeAccount]?
    public var `import`: MeImport?
    public var badges: MeBadges?
    /// The version of the public catalogue: pass it to its requests, then their answers never change.
    public var catalogVersion: String?

    public init(
        user: MeUser, entitlement: Entitlement, flags: [String: Bool] = [:], buildId: String = "",
        onboarding: OnboardingState? = nil, accounts: [MeAccount]? = nil, import: MeImport? = nil, badges: MeBadges? = nil,
        catalogVersion: String? = nil
    ) {
        self.user = user
        self.entitlement = entitlement
        self.flags = flags
        self.buildId = buildId
        self.onboarding = onboarding
        self.accounts = accounts
        self.import = `import`
        self.badges = badges
        self.catalogVersion = catalogVersion
    }
}

public struct MeUser: Codable, Hashable, Sendable {
    public enum Role: String, UnknownDecodable {
        case user, admin, unknown
    }

    public var ref: String
    public var code: String
    public var name: String
    /// The person's own address. Never log it and never send it to analytics.
    public var email: String
    public var avatarUrl: String?
    public var role: Role
    public var onboarded: Bool
    /// "Blitz 1184", "Rapid 1320"
    public var ratingLabel: String?
    /// IANA name.
    public var timeZone: String?
    /// The `appAccountToken` of store purchases: it ties a purchase to this person.
    public var storeToken: String?

    public init(
        ref: String, code: String, name: String, email: String, avatarUrl: String? = nil, role: Role = .user,
        onboarded: Bool, ratingLabel: String? = nil, timeZone: String? = nil, storeToken: String? = nil
    ) {
        self.ref = ref
        self.code = code
        self.name = name
        self.email = email
        self.avatarUrl = avatarUrl
        self.role = role
        self.onboarded = onboarded
        self.ratingLabel = ratingLabel
        self.timeZone = timeZone
        self.storeToken = storeToken
    }
}

public enum ChessProvider: String, UnknownDecodable {
    case chesscom, lichess, unknown
}

public struct MeAccount: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable {
        case linked, queued, syncing, error, unknown
        case waitingForMembership = "waiting_for_membership"
        case rateLimited = "rate_limited"
    }

    public var provider: ChessProvider
    public var username: String
    public var status: Status
    public var lastSyncAt: Date?

    public init(provider: ChessProvider, username: String, status: Status, lastSyncAt: Date? = nil) {
        self.provider = provider
        self.username = username
        self.status = status
        self.lastSyncAt = lastSyncAt
    }
}

/// The running import, or one that ended in the last 24 hours.
public struct MeImport: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable {
        case queued, running, done, failed, cancelled, unknown
        case waitingForMembership = "waiting_for_membership"
    }

    public enum Phase: String, UnknownDecodable {
        case reading, saving, unknown
    }

    public var ref: String
    public var provider: ChessProvider
    public var status: Status
    public var phase: Phase?
    public var imported: Int
    public var total: Int?

    public init(ref: String, provider: ChessProvider, status: Status, phase: Phase? = nil, imported: Int, total: Int? = nil) {
        self.ref = ref
        self.provider = provider
        self.status = status
        self.phase = phase
        self.imported = imported
        self.total = total
    }
}

public struct MeBadges: Codable, Hashable, Sendable {
    public var bankDue: Int
    /// The dot on the Train tab.
    public var trainDot: Bool
    public var weaknessReady: Bool?

    public init(bankDue: Int, trainDot: Bool, weaknessReady: Bool? = nil) {
        self.bankDue = bankDue
        self.trainDot = trainDot
        self.weaknessReady = weaknessReady
    }
}

/// `packages/contracts/src/http/onboarding.ts` `OnboardingView`.
public struct OnboardingState: Codable, Hashable, Sendable {
    public var step: OnboardingStep
    public var done: Bool
    public var ratingBand: RatingBand?
    public var ratingBandSource: String?
    public var initialRating: Int?
    public var goals: [OnboardingGoal]
    public var dailyMinutes: Int?
    public var onboardedAt: Date?

    public init(
        step: OnboardingStep, done: Bool, ratingBand: RatingBand? = nil, ratingBandSource: String? = nil,
        initialRating: Int? = nil, goals: [OnboardingGoal] = [], dailyMinutes: Int? = nil, onboardedAt: Date? = nil
    ) {
        self.step = step
        self.done = done
        self.ratingBand = ratingBand
        self.ratingBandSource = ratingBandSource
        self.initialRating = initialRating
        self.goals = goals
        self.dailyMinutes = dailyMinutes
        self.onboardedAt = onboardedAt
    }
}

public enum OnboardingStep: String, UnknownDecodable, CaseIterable {
    case welcome, link, confirm, level, goals, plan, activating, done, unknown
}

public enum RatingBand: String, UnknownDecodable, CaseIterable {
    case newToChess = "new_to_chess"
    case under800 = "under_800"
    case r800to1200 = "r800_1200"
    case r1200to1600 = "r1200_1600"
    case r1600to2000 = "r1600_2000"
    case r2000plus = "r2000_plus"
    case unknown
}

public enum OnboardingGoal: String, UnknownDecodable, CaseIterable {
    case stopBlundering = "stop_blundering"
    case learnOpenings = "learn_openings"
    case improveEndgames = "improve_endgames"
    case studyLegends = "study_legends"
    case playFriends = "play_friends"
    case unknown
}

extension APIRequest where Value == Me {
    public static func me() -> Self { Self(.get, "/api/me", access: .user, keepsCopy: true) }
}
