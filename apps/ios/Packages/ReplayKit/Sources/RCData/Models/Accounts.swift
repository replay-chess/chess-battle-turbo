import Foundation

// Linked Chess.com and Lichess accounts and their imports: `packages/contracts/src/http/accounts.ts`, `import.ts`.

/// Ratings by pool. A pool without games is missing.
public struct AccountRatings: Codable, Hashable, Sendable {
    public struct Entry: Codable, Hashable, Sendable {
        public var rating: Int
        public var best: Int?
        public var games: Int
    }

    public var bullet: Entry?
    public var blitz: Entry?
    public var rapid: Entry?
    public var classical: Entry?
    public var daily: Entry?

    public subscript(_ pool: TimeClass) -> Entry? {
        switch pool {
        case .bullet: bullet
        case .blitz: blitz
        case .rapid: rapid
        case .classical: classical
        case .daily: daily
        case .untimed, .unknown: nil
        }
    }
}

public struct AccountHeadline: Codable, Hashable, Sendable {
    public var timeClass: TimeClass
    public var rating: Int
}

/// An account on the other site, before it is linked.
public struct AccountLookup: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable {
        case found, unknown
        case isPrivate = "private"
        case noGames = "no_games"
    }

    public struct Profile: Codable, Hashable, Sendable {
        public var username: String
        public var displayUsername: String
        public var name: String?
        public var avatarUrl: String?
        public var countryCode: String?
        public var joinedAt: Date?
        /// "GM"
        public var title: String?
    }

    public var status: Status
    public var profile: Profile
    public var ratings: AccountRatings
    public var headline: AccountHeadline?
    public var totalRatedGames: Int
}

/// "Is this you?": the account and its last games.
public struct AccountPreview: Codable, Hashable, Sendable {
    public struct Game: Codable, Hashable, Sendable {
        public var result: GameOutcome
        public var opponentName: String
        public var opponentRating: Int?
        public var openingName: String?
        public var timeClass: TimeClass
        public var endedAt: Date
    }

    public var provider: ChessProvider
    public var account: AccountLookup
    /// At most 5; nil when the site did not answer in time.
    public var recent: [Game]?
    /// Already linked to this person.
    public var linked: Bool
}

public struct ImportFailure: Codable, Hashable, Sendable {
    public enum Code: String, UnknownDecodable {
        case closed, upstream, timeout, `internal`, unknown
        case notFound = "not_found"
        case rateLimited = "rate_limited"
    }

    public var code: Code
    public var at: Date
    public var retryAt: Date?
}

/// One import of games.
public struct ImportRun: Codable, Hashable, Sendable, Identifiable {
    public enum Trigger: String, UnknownDecodable { case initial, manual, daily, retry, unknown }

    public var ref: String
    public var provider: ChessProvider
    public var trigger: Trigger
    public var status: MeImport.Status
    public var phase: MeImport.Phase?
    public var seen: Int
    public var total: Int?
    public var imported: Int
    public var skipped: Int
    public var analysisQueued: Int
    public var analysed: Int
    public var error: ImportFailure?
    public var startedAt: Date?
    public var finishedAt: Date?
    public var updatedAt: Date

    public var id: String { ref }
}

public struct LinkedAccount: Codable, Hashable, Sendable, Identifiable {
    public var provider: ChessProvider
    public var username: String
    public var displayName: String?
    public var avatarUrl: String?
    public var title: String?
    public var ratings: AccountRatings
    public var headline: AccountHeadline?
    public var totalRatedGames: Int?
    public var verified: Bool
    public var status: MeAccount.Status
    public var autoImport: Bool
    public var lastSyncAt: Date?
    public var lastSyncOkAt: Date?
    public var nextAllowedSyncAt: Date?
    public var nextAutoSyncAt: Date?
    public var importedCount: Int
    public var skippedCount: Int
    public var lastError: ImportFailure?
    public var run: ImportRun?

    public var id: ChessProvider { provider }
}

public struct LinkedAccounts: Codable, Hashable, Sendable {
    @Lossy public var items: [LinkedAccount]
}

/// The answer after an account was linked.
public struct AccountLinked: Codable, Hashable, Sendable {
    public var account: LinkedAccount
    public var run: ImportRun?
    public var onboarding: OnboardingState?
}

public struct ImportRunAnswer: Codable, Hashable, Sendable {
    public var run: ImportRun
}

public struct AccountUnlinked: Codable, Hashable, Sendable {
    public struct Purge: Codable, Hashable, Sendable { public var games: Int }
    public var removed: Bool
    /// The imported games that are deleted with it.
    public var purge: Purge?
}

public struct ImportStatus: Codable, Hashable, Sendable {
    public struct FirstReview: Codable, Hashable, Sendable {
        public var gameRef: String
        public var analysisStatus: AnalysisStatus
        public var momentsCount: Int?
    }

    public var runs: [ImportRun]
    public var firstReview: FirstReview?
}

/// Where an account is linked from.
public enum LinkContext: String, Codable, Hashable, Sendable { case onboarding, settings }

/// The body of `POST /api/accounts/lichess/exchange` (ARCHITECTURE R8): the app asked Lichess with PKCE, the server
/// turns the code into a link.
public struct LichessExchange: Codable, Hashable, Sendable {
    public var code: String
    public var codeVerifier: String
    /// Exactly the address the authorisation was asked with; the server knows a fixed list.
    public var redirectUri: String
    public var context: LinkContext

    public init(code: String, codeVerifier: String, redirectUri: String, context: LinkContext) {
        self.code = code
        self.codeVerifier = codeVerifier
        self.redirectUri = redirectUri
        self.context = context
    }
}

private let accountCaches = ["/api/accounts", "/api/import/status", "/api/me", "/api/home"]

extension APIRequest where Value == LinkedAccounts {
    public static func accounts() -> Self { Self(.get, "/api/accounts", cache: .maxAge(.seconds(60)), keepsCopy: true) }
}

extension APIRequest where Value == AccountLookup {
    /// 404 when Chess.com has no such player.
    public static func lookUpChessCom(_ username: String) -> Self {
        Self(.post, "/api/accounts/chesscom/lookup", body: ["username": username], cache: .none)
    }
}

extension APIRequest where Value == AccountPreview {
    /// `username` is needed for Chess.com before linking; a linked account needs none.
    public static func accountPreview(_ provider: ChessProvider, username: String? = nil) -> Self {
        Self(.get, "/api/accounts/\(provider.rawValue)/preview", query: Query().with("username", username), cache: .none)
    }
}

extension APIRequest where Value == AccountLinked {
    public static func linkChessCom(_ username: String, context: LinkContext, key: String = .idempotencyKey()) -> Self {
        Self(
            .post, "/api/accounts/chesscom", body: ["username": username, "context": context.rawValue], idempotencyKey: key,
            cache: .none, invalidates: accountCaches)
    }

    public static func linkLichess(_ exchange: LichessExchange, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/accounts/lichess/exchange", body: exchange, idempotencyKey: key, cache: .none, invalidates: accountCaches)
    }
}

extension APIRequest where Value == ImportRunAnswer {
    public static func syncAccount(_ provider: ChessProvider) -> Self {
        Self(.post, "/api/accounts/\(provider.rawValue)/sync", body: EmptyBody(), access: .member, cache: .none, invalidates: accountCaches)
    }

    public static func retryImport(_ ref: String) -> Self {
        Self(.post, "/api/import/\(ref.pathSegment)/retry", body: EmptyBody(), access: .member, cache: .none, invalidates: accountCaches)
    }
}

extension APIRequest where Value == LinkedAccount {
    public static func setAutoImport(_ provider: ChessProvider, _ on: Bool, timeZone: String? = nil) -> Self {
        Self(
            .patch, "/api/accounts/\(provider.rawValue)", body: SetAutoImportBody(autoImport: on, timeZone: timeZone), cache: .none,
            invalidates: ["/api/accounts"])
    }
}

extension APIRequest where Value == AccountUnlinked {
    public static func unlinkAccount(_ provider: ChessProvider, deleteGames: Bool) -> Self {
        Self(
            .delete, "/api/accounts/\(provider.rawValue)", query: [("deleteGames", deleteGames ? "1" : "0")], cache: .none,
            invalidates: accountCaches + ["/api/me/games"])
    }
}

extension APIRequest where Value == ImportStatus {
    public static func importStatus() -> Self { Self(.get, "/api/import/status") }
}

// MARK: - Bodies

private struct SetAutoImportBody: Encodable {
    var autoImport: Bool
    var timeZone: String?
}
