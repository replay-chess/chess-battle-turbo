import Foundation
import RCChess

// Arenas: `packages/contracts/src/http/tournaments.ts`, docs/native/analysis/10 §8.

public enum TournamentPhase: String, UnknownDecodable {
    case upcoming, lobby, live, finishing, finished, cancelled, unknown
}

public struct TournamentPerson: Codable, Hashable, Sendable {
    /// Nil when the account is gone.
    public var ref: String?
    public var username: String?
    public var displayName: String
    public var initials: String
    public var avatarUrl: String?
    public var rating: Int?
}

public struct TournamentClock: Codable, Hashable, Sendable {
    public var initialSeconds: Int
    public var incrementSeconds: Int
    public var label: String
    public var pool: TimeClass
}

public struct TournamentPosition: Codable, Hashable, Sendable {
    public var order: Int
    public var label: String
    public var fen: String
    public var sideToMove: Side
    public var note: String?
}

public struct TournamentScoring: Codable, Hashable, Sendable {
    public var win: Int
    public var draw: Int
    /// Wins in a row count double.
    public var fire: Bool
}

public struct TournamentCard: Codable, Hashable, Sendable, Identifiable {
    public enum Visibility: String, UnknownDecodable { case `public`, invite, unknown }

    public var ref: String
    public var slug: String
    public var name: String
    public var description: String
    public var clock: TournamentClock
    public var durationMinutes: Int
    public var source: TournamentPosition
    public var positionsCount: Int
    public var players: Int
    /// The most players, nil = no limit.
    public var cap: Int?
    public var liveGames: Int
    public var phase: TournamentPhase
    public var startsAt: Date
    public var lobbyOpensAt: Date
    public var endsAt: Date?
    public var lateJoinUntil: Date?
    public var finishedAt: Date?
    public var scoring: TournamentScoring
    @Lossy public var topAvatars: [TournamentPerson]
    public var visibility: Visibility

    public var id: String { slug }
}

public struct TournamentPage: Codable, Hashable, Sendable {
    public struct Counts: Codable, Hashable, Sendable {
        public var live: Int
        public var upcoming: Int
        public var finished: Int
    }
    /// On the first page only.
    public var counts: Counts?
    @Lossy public var items: [TournamentCard]
}

public struct StandingRow: Codable, Hashable, Sendable {
    public var rank: Int
    public var prevRank: Int?
    public var player: TournamentPerson
    public var games: Int
    public var score: Int
    public var w: Int
    public var d: Int
    public var l: Int
    public var streak: Int
    public var fire: Bool
}

/// `GET /api/tournaments/{slug}`
public struct TournamentSnapshot: Codable, Hashable, Sendable {
    /// Everything of the card, and more.
    @dynamicMemberLookup
    public struct Detail: Codable, Hashable, Sendable {
        public var card: TournamentCard
        public var host: TournamentPerson?
        public var positions: [TournamentPosition]
        public var startedAt: Date?
        public var cancelledReason: String?

        public subscript<T>(dynamicMember path: KeyPath<TournamentCard, T>) -> T { card[keyPath: path] }

        private enum CodingKeys: String, CodingKey { case host, positions, startedAt, cancelledReason }

        public init(from decoder: any Decoder) throws {
            card = try TournamentCard(from: decoder)
            let c = try decoder.container(keyedBy: CodingKeys.self)
            host = try c.decodeIfPresent(TournamentPerson.self, forKey: .host)
            positions = try c.decode([TournamentPosition].self, forKey: .positions)
            startedAt = try c.decodeIfPresent(Date.self, forKey: .startedAt)
            cancelledReason = try c.decodeIfPresent(String.self, forKey: .cancelledReason)
        }

        public func encode(to encoder: any Encoder) throws {
            try card.encode(to: encoder)
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(host, forKey: .host)
            try c.encode(positions, forKey: .positions)
            try c.encode(startedAt, forKey: .startedAt)
            try c.encode(cancelledReason, forKey: .cancelledReason)
        }
    }

    public struct TopBoard: Codable, Hashable, Sendable {
        public struct Player: Codable, Hashable, Sendable {
            public var ref: String?
            public var username: String?
            public var displayName: String
            public var initials: String
            public var avatarUrl: String?
            public var rating: Int?
            public var rank: Int?
            public var score: Int
            public var fire: Bool
        }

        public var gameRef: String
        public var moveNo: Int
        public var fen: String
        public var lastMove: MoveSquares?
        public var clocks: Clocks?
        public var white: Player
        public var black: Player
        public var gamesPlayed: BySide<Int>
    }

    public var tournament: Detail
    /// Rises with every change of the standings.
    public var standingsVersion: Int
    public var topBoardHint: TopBoard?
    /// Milliseconds since 1970.
    public var serverNow: Int
}

public struct TournamentParticipant: Codable, Hashable, Sendable {
    public enum Tag: String, UnknownDecodable { case host, you, unknown }
    public var player: TournamentPerson
    public var seed: Int
    public var joinedAt: Date
    public var tags: [Tag]
}

/// `GET /api/tournaments/{slug}/me`
public struct MyTournament: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case idle, unknown
        case notParticipant = "not_participant"
        case inGame = "in_game"
    }

    public var participant: Bool
    public var isHost: Bool
    public var canLeave: Bool
    public var seed: Int?
    public var of: Int
    public var row: StandingRow?
    public var state: State
    public var currentGameRef: String?
    public var inviteUrl: String?
    /// For an arena by invitation: the `code` of the public reads.
    public var accessCode: String?
    public var entitled: Bool
}

public struct TournamentJoined: Codable, Hashable, Sendable {
    public var me: MyTournament
    public var lobbyUrl: String
}

public struct Standings: Codable, Hashable, Sendable {
    public var version: Int
    public var total: Int
    @Lossy public var rows: [StandingRow]
}

public struct TournamentStarted: Codable, Hashable, Sendable {
    public var phase: TournamentPhase
    public var startedAt: Date
    public var endsAt: Date
    public var lateJoinUntil: Date
}

public struct TournamentEnded: Codable, Hashable, Sendable { public var endsAt: Date }

public struct TournamentResults: Codable, Hashable, Sendable {
    public struct Info: Codable, Hashable, Sendable {
        public var slug: String
        public var name: String
        public var finishedAt: Date
        public var clock: TournamentClock
        public var players: Int
    }
    public var tournament: Info
    public var podium: [StandingRow]
    @Lossy public var standings: [StandingRow]
}

/// `GET /api/tournaments/{slug}/results/me`
public struct MyTournamentResults: Codable, Hashable, Sendable {
    public struct BestGame: Codable, Hashable, Sendable {
        public var gameRef: String
        public var headline: String
        public var opponent: TournamentPerson
    }

    public struct Row: Codable, Hashable, Sendable, Identifiable {
        public var gameRef: String
        public var result: GameOutcome
        public var opponent: TournamentPerson
        public var note: String?
        public var points: Int
        public var fire: Bool
        public var playedAt: Date
        public var id: String { gameRef }
    }

    public var played: Bool
    public var rank: Int?
    public var of: Int
    public var score: Int
    public var games: Int
    public var w: Int
    public var d: Int
    public var l: Int
    public var ratingDelta: Int?
    public var bestGame: BestGame?
    public var coachMoments: Int?
    public var pendingAnalyses: Int
    @Lossy public var rows: [Row]
}

/// `GET /api/tournament-invites/{code}`
public struct TournamentInvite: Codable, Hashable, Sendable {
    public enum JoinState: String, UnknownDecodable {
        case open, closed, full, cancelled, unknown
        case startingSoon = "starting_soon"
        case lateEntry = "late_entry"
    }

    public var tournament: TournamentCard
    public var format: String
    public var inviter: TournamentPerson?
    public var joinState: JoinState
    /// Milliseconds since 1970.
    public var serverNow: Int
}

/// `GET /api/me/tournaments`
public struct MyTournaments: Codable, Hashable, Sendable {
    public struct Item: Codable, Hashable, Sendable, Identifiable {
        public var slug: String
        public var phase: TournamentPhase
        public var rank: Int?
        public var score: Int
        public var card: TournamentCard?
        public var id: String { slug }
    }
    @Lossy public var items: [Item]
}

public enum MyTournamentStatus: String, Hashable, Sendable, CaseIterable { case lobby, active, completed }

// MARK: - Endpoints
//
// `code` is the invitation or access code of an arena by invitation; public ones need none.

extension APIRequest {
    fileprivate static func arena(
        _ slug: String, _ rest: String = "", method: HTTPMethod = .get, query: Query = [], code: String? = nil,
        access: APIAccess = .open, body: (any Encodable & Sendable)? = nil, cache: APICachePolicy = .revalidate
    ) -> Self {
        let base = "/api/tournaments/\(slug.pathSegment)"
        return Self(
            method, base + rest, query: query.with("c", code), body: body, access: access, cache: method == .get ? cache : .none,
            invalidates: method == .get ? [] : [base, "/api/tournaments", "/api/me/tournaments"])
    }
}

extension APIRequest where Value == TournamentPage {
    public static func tournaments(_ tab: TournamentListTab, cursor: String? = nil, limit: Int = 20) -> Self {
        Self(
            .get, "/api/tournaments", query: [("tab", tab.rawValue)].with("cursor", cursor).with("limit", limit), access: .open,
            keepsCopy: cursor == nil)
    }
}

extension APIRequest where Value == TournamentSnapshot {
    public static func tournament(_ slug: String, code: String? = nil) -> Self { arena(slug, code: code) }
}

extension APIRequest where Value == [TournamentParticipant] {
    public static func participants(_ slug: String, search: String? = nil, cursor: String? = nil, limit: Int = 50, code: String? = nil) -> Self {
        arena(slug, "/participants", query: Query().with("q", search).with("cursor", cursor).with("limit", limit), code: code)
    }
}

extension APIRequest where Value == TournamentJoined {
    public static func joinTournament(_ slug: String, inviteCode: String? = nil) -> Self {
        arena(slug, "/participants", method: .post, access: .member, body: JoinTournamentBody(inviteCode: inviteCode))
    }
}

extension APIRequest where Value == NoContent {
    public static func leaveTournament(_ slug: String) -> Self { arena(slug, "/participants/me", method: .delete, access: .user) }
}

extension APIRequest where Value == Standings {
    /// `after` is a rank. `minVersion` asks for standings at least as new as the ones on screen.
    public static func standings(_ slug: String, after: Int? = nil, limit: Int = 50, minVersion: Int? = nil, code: String? = nil) -> Self {
        arena(slug, "/standings", query: Query().with("after", after).with("limit", limit).with("minVersion", minVersion), code: code)
    }
}

extension APIRequest where Value == MyTournament {
    public static func myTournament(_ slug: String) -> Self { arena(slug, "/me", access: .user, cache: .none) }
}

extension APIRequest where Value == TournamentStarted {
    /// The host only.
    public static func startTournament(_ slug: String) -> Self { arena(slug, "/start", method: .post, access: .user, body: EmptyBody()) }
}

extension APIRequest where Value == TournamentEnded {
    /// The host only.
    public static func endTournament(_ slug: String) -> Self { arena(slug, "/end", method: .post, access: .user, body: EmptyBody()) }
}

extension APIRequest where Value == TournamentResults {
    public static func tournamentResults(_ slug: String, code: String? = nil) -> Self { arena(slug, "/results", code: code) }
}

extension APIRequest where Value == MyTournamentResults {
    public static func myTournamentResults(_ slug: String) -> Self { arena(slug, "/results/me", access: .user, cache: .none) }
}

extension APIRequest where Value == TournamentInvite {
    /// `inviter` is the link's `i`.
    public static func tournamentInvite(_ code: String, inviter: String? = nil) -> Self {
        Self(.get, "/api/tournament-invites/\(code.pathSegment)", query: Query().with("i", inviter), access: .open)
    }
}

extension APIRequest where Value == MyTournaments {
    public static func myTournaments(_ statuses: [MyTournamentStatus] = MyTournamentStatus.allCases) -> Self {
        Self(.get, "/api/me/tournaments", query: [("status", statuses.map(\.rawValue).joined(separator: ","))], cache: .none)
    }
}

// MARK: - Bodies

private struct JoinTournamentBody: Encodable { var inviteCode: String? }
