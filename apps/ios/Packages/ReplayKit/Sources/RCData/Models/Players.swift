import Foundation

// Players' public pages, search and the person's own numbers: `packages/contracts/src/http/players.ts`.

public struct PlayerHeadline: Codable, Hashable, Sendable {
    /// "Blitz"
    public var label: String
    public var rating: Int
}

/// `[time, rating]`: seconds since 1970 and the rating after it.
public struct RatingPoint: Codable, Hashable, Sendable {
    public var at: Int
    public var rating: Int

    public init(from decoder: any Decoder) throws {
        var c = try decoder.unkeyedContainer()
        at = try c.decode(Int.self)
        rating = try c.decode(Int.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(at)
        try c.encode(rating)
    }
}

public struct RatingHistory: Codable, Hashable, Sendable {
    public var pool: TimeClass
    public var points: [RatingPoint]
    public var first: Int?
    public var last: Int?
    public var peak: Int?
    public var peakAt: Date?
    public var delta: Int?
    public var aria: String
}

public struct MilestoneItem: Codable, Hashable, Sendable, Identifiable {
    public var kind: String
    public var key: String
    public var title: String
    public var detail: String?
    public var fen: String?
    public var href: String?
    public var progress: Int
    public var target: Int
    /// Nil = not reached yet.
    public var achievedAt: Date?
    /// Most kinds have an empty `key`.
    public var id: String { kind + ":" + key }
}

public struct Milestones: Codable, Hashable, Sendable {
    @Lossy public var achieved: [MilestoneItem]
    @Lossy public var next: [MilestoneItem]
}

public enum ProfileVisibility: String, UnknownDecodable, CaseIterable {
    case `public`, `private`, unknown
    public static let allCases: [ProfileVisibility] = [.public, .private]
}

public enum ProfileAccess: String, UnknownDecodable { case full, limited, unknown }

/// `GET /api/players/{username}` and `GET /api/me/profile/overview`.
public struct PlayerProfile: Codable, Hashable, Sendable {
    public struct Rating: Codable, Hashable, Sendable {
        public var rating: Int
        public var peak: Int
        public var games: Int
        public var provisional: Bool
    }

    public struct Linked: Codable, Hashable, Sendable {
        public var provider: ChessProvider
        public var username: String
        public var rating: Int?
    }

    public struct Player: Codable, Hashable, Sendable {
        public var username: String
        public var displayName: String
        public var initials: String
        public var avatarUrl: String?
        public var headline: PlayerHeadline?
        public var bio: String?
        /// "IN"
        public var countryCode: String?
        public var joinedAt: Date
        public var visibility: ProfileVisibility
        /// By pool: "bullet", "blitz", …
        public var ratings: [String: Rating]
        public var gamesTotal: Int?
        public var gamesImported: Int?
        public var linked: [Linked]
        public var ref: String

        public func rating(_ pool: TimeClass) -> Rating? { ratings[pool.rawValue] }
    }

    public struct Strengths: Codable, Hashable, Sendable {
        public var costsMost: String
        public var clock: String
        public var strength: String
        public var href: String
    }

    public struct StrengthsProgress: Codable, Hashable, Sendable {
        public var analysed: Int
        public var needed: Int
    }

    public struct Overview: Codable, Hashable, Sendable {
        public var defaultPool: TimeClass
        public var ratingHistory: RatingHistory?
        @Lossy public var recentGames: [GameRow]
        public var strengths: Strengths?
        public var strengthsProgress: StrengthsProgress
        @Lossy public var milestones: [MilestoneItem]
    }

    public struct States: Codable, Hashable, Sendable {
        public var newUser: Bool
        public var notLinked: Bool
    }

    public var player: Player
    public var access: ProfileAccess
    /// Nil when `access` is limited.
    public var overview: Overview?
    public var states: States
}

/// `GET /api/players/{username}/me`: what the signed-in person may do on a player's page.
public struct PlayerRelation: Codable, Hashable, Sendable {
    public enum Relation: String, UnknownDecodable {
        case `self`, member, unknown
        case nonMember = "non_member"
    }

    public struct HeadToHead: Codable, Hashable, Sendable {
        public struct Game: Codable, Hashable, Sendable {
            public var gameRef: String
            public var playedAt: Date
        }
        public struct Last: Codable, Hashable, Sendable {
            public var gameRef: String
            public var summary: String
            public var playedAt: Date
            public var href: String?
        }
        public var w: Int
        public var d: Int
        public var l: Int
        public var recent: [Game]
        public var last: Last?
    }

    public var relation: Relation
    public var access: ProfileAccess
    public var canChallenge: Bool
    public var blocked: Bool
    /// For `presence:watch` on the socket.
    public var presenceTicket: String?
    public var h2h: HeadToHead?
}

public struct PlayerStats: Codable, Hashable, Sendable {
    /// `you` and `band` are accuracies, `analysed` the number of games.
    public struct Phase: Codable, Hashable, Sendable {
        public var you: Double?
        public var band: Double?
        public var analysed: Int
    }

    public struct Phases: Codable, Hashable, Sendable {
        public var opening: Phase
        public var middlegame: Phase
        public var endgame: Phase
    }

    public struct Band: Codable, Hashable, Sendable {
        public var lo: Int
        public var hi: Int
        public var label: String
    }

    public struct Highlights: Codable, Hashable, Sendable {
        public struct Highest: Codable, Hashable, Sendable {
            public var rating: Int
            public var at: Date
        }
        public struct BestWin: Codable, Hashable, Sendable {
            public var opponent: String
            public var rating: Int
            public var gameRef: String
            public var title: String?
            public var at: Date
        }
        public struct Streak: Codable, Hashable, Sendable {
            public var n: Int
            public var from: Date
            public var to: Date
        }
        public var highest: Highest?
        public var bestWin: BestWin?
        public var bestStreak: Streak?
        public var avgOpponent: Int?
    }

    public struct ByColour: Codable, Hashable, Sendable {
        public var whiteScorePct: Int?
        public var blackScorePct: Int?
    }

    public var pool: TimeClass
    /// "90d"
    public var window: String
    public var games: Int
    public var wins: Int
    public var draws: Int
    public var losses: Int
    public var statLine: String?
    public var phases: Phases
    public var band: Band?
    public var pendingAnalysis: Int
    public var highlights: Highlights
    public var byColour: ByColour
    /// False = fewer than 5 games in the window.
    public var enough: Bool
}

public struct PlayerCard: Codable, Hashable, Sendable, Identifiable {
    public var username: String
    public var displayName: String
    public var initials: String
    public var avatarUrl: String?
    public var headline: PlayerHeadline?
    public var id: String { username }
}

public struct PlayerSearch: Codable, Hashable, Sendable {
    @Lossy public var items: [PlayerCard]
}

/// The filter of a player's Games tab.
public struct PlayerGamesFilter: Hashable, Sendable {
    public var result: GameOutcome?
    /// 2 to 40 characters.
    public var search: String?
    public var pool: TimeClass?
    /// Only games of ReplayChess, or all sources.
    public var sources: [GameSource]
    /// Slug.
    public var legend: String?

    public init(result: GameOutcome? = nil, search: String? = nil, pool: TimeClass? = nil, sources: [GameSource] = [], legend: String? = nil) {
        self.result = result
        self.search = search
        self.pool = pool
        self.sources = sources
        self.legend = legend
    }
}

// MARK: - Endpoints
//
// `/api/players/{username}` follows a renamed player by a redirect.

extension APIRequest {
    fileprivate static func player(_ username: String, _ rest: String = "", query: Query = []) -> Self {
        Self(.get, "/api/players/\(username.pathSegment)\(rest)", query: query, access: .open)
    }
}

extension APIRequest where Value == PlayerProfile {
    public static func player(_ username: String) -> Self { player(username, "") }
    /// The person's own page, also when it is private. 404 `no_username` before a username exists.
    public static func myProfileOverview() -> Self { Self(.get, "/api/me/profile/overview", keepsCopy: true) }
    /// The page behind the old `/profile/{ref}` links.
    public static func player(ref: String) -> Self { Self(.get, "/api/profile/\(ref.pathSegment)", access: .open) }
}

extension APIRequest where Value == PlayerRelation {
    public static func playerRelation(_ username: String) -> Self {
        Self(.get, "/api/players/\(username.pathSegment)/me", cache: .none)
    }
}

extension APIRequest where Value == RatingHistory {
    public static func ratingHistory(of username: String, pool: TimeClass? = nil) -> Self {
        player(username, "/rating-history", query: Query().with("pool", pool?.rawValue))
    }
    public static func myRatingHistory(pool: TimeClass? = nil) -> Self {
        Self(.get, "/api/me/rating-history", query: Query().with("pool", pool?.rawValue))
    }
}

extension APIRequest where Value == PlayerStats {
    public static func stats(of username: String, pool: TimeClass? = nil) -> Self {
        player(username, "/stats", query: Query().with("pool", pool?.rawValue))
    }
    public static func myStats(pool: TimeClass? = nil) -> Self {
        Self(.get, "/api/me/stats", query: Query().with("pool", pool?.rawValue))
    }
}

extension APIRequest where Value == Milestones {
    public static func milestones(of username: String) -> Self { player(username, "/milestones") }
    public static func myMilestones() -> Self { Self(.get, "/api/me/milestones") }
}

extension APIRequest where Value == [GameRow] {
    /// `limit` 0 answers the count only (`total`).
    public static func games(of username: String, _ filter: PlayerGamesFilter = PlayerGamesFilter(), cursor: String? = nil, limit: Int = 30) -> Self {
        player(
            username, "/games",
            query: Query()
                .with("result", filter.result?.rawValue)
                .with("src", filter.sources.isEmpty ? nil : filter.sources.map(\.rawValue).joined(separator: ","))
                .with("legend", filter.legend)
                .with("q", filter.search)
                .with("pool", filter.pool?.rawValue)
                .with("cursor", cursor)
                .with("limit", limit))
    }
}

extension APIRequest where Value == PlayerSearch {
    /// Signed in: people who blocked the person are left out.
    public static func searchPlayers(_ text: String, limit: Int = 5, signedIn: Bool) -> Self {
        signedIn
            ? Self(.get, "/api/me/players/search", query: [("q", text)].with("limit", limit), cache: .none)
            : Self(.get, "/api/players/search", query: [("q", text)].with("limit", limit), access: .open, cache: .none)
    }
}
