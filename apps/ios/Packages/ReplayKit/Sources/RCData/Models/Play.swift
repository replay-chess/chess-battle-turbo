import Foundation
import RCChess

// The Play hub, friend challenges and shared positions: `packages/contracts/src/http/play-hub.ts`, `challenges.ts`,
// `position-share.ts`.

/// `GET /api/play/hub`
public struct PlayHub: Codable, Hashable, Sendable {
    public struct Position: Codable, Hashable, Sendable, Identifiable {
        public var slug: String
        public var fen: String
        public var heroSide: Side
        @Known public var tc: TimeControl?
        public var name: String
        public var sub: String
        public var theme: String?
        public var whiteName: String
        public var blackName: String
        public var white: String
        public var black: String
        public var event: String?
        public var year: Int?
        public var themes: [String]
        public var sideToMove: Side
        public var label: String
        public var id: String { slug }
    }

    /// The position of the day.
    public struct DailyPosition: Codable, Hashable, Sendable {
        public var slug: String
        public var fen: String
        public var name: String
        public var sub: String
        public var label: String
    }

    public struct Rating: Codable, Hashable, Sendable {
        public var rating: Int
        public var games: Int
        /// False = a starting value, no game was played.
        public var known: Bool
    }

    public struct Ratings: Codable, Hashable, Sendable {
        public var bullet: Rating
        public var blitz: Rating
        public var rapid: Rating
        private enum CodingKeys: String, CodingKey {
            case bullet = "BULLET"
            case blitz = "BLITZ"
            case rapid = "RAPID"
        }

        public subscript(_ pool: TimeClass) -> Rating? {
            switch pool {
            case .bullet: bullet
            case .blitz: blitz
            case .rapid: rapid
            default: nil
            }
        }
    }

    public struct LiveGame: Codable, Hashable, Sendable {
        public enum Mode: String, UnknownDecodable {
            case online = "ONLINE"
            case friend = "FRIEND"
            case tournament = "TOURNAMENT"
            case unknown
        }
        public var ref: String
        public var mode: Mode
        public var status: GameStatus
        public var color: Side
        public var opponentName: String?
    }

    public var legendPractice: Bool
    @Lossy public var positions: [Position]
    /// Positions a rated game may start from.
    public var ratedSlugs: [String]
    public var pod: DailyPosition?
    public var ratings: Ratings
    /// The game the person is in.
    public var liveGame: LiveGame?
    /// Milliseconds since 1970.
    public var serverNow: Int
}

/// `GET /api/play/legend/{slug}/resume`
public struct LegendResume: Codable, Hashable, Sendable {
    /// The unfinished practice game of this position.
    public var gameRef: String?
}

// MARK: - Challenges

public struct Challenge: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable { case open, accepted, expired, cancelled, declined, unavailable, unknown }

    public struct Player: Codable, Hashable, Sendable {
        public var ref: String
        public var username: String?
        public var displayName: String
        public var initials: String
        public var avatarUrl: String?
        public var rating: Int?
        public var provisional: Bool
    }

    public struct Clock: Codable, Hashable, Sendable {
        @Known public var preset: TimeControl?
        public var initialSeconds: Int
        public var incrementSeconds: Int
        /// "5+3"
        public var label: String
        /// "5 minutes, 3 seconds a move"
        public var long: String
        public var group: TimeClass
    }

    public struct Position: Codable, Hashable, Sendable {
        public var slug: String?
        public var name: String
        public var event: String?
        public var year: Int?
        public var sideToMove: Side
        public var afterLabel: String?
        public var fen: String
    }

    /// Where the game starts.
    public enum Start: String, UnknownDecodable { case start, legend, shared, unknown }

    public var code: String
    public var status: Status
    public var creator: Player
    public var tc: Clock
    public var rated: Bool
    @Known public var creatorColor: ColorChoice?
    public var startFrom: Start
    public var position: Position?
    /// 0 or 30.
    public var studySeconds: Int
    public var expiresAt: Date
    public var createdAt: Date
    public var gameRef: String?
}

public struct ChallengeCreated: Codable, Hashable, Sendable {
    public var code: String
    /// The link to send.
    public var url: String
    public var expiresAt: Date
    public var challenge: Challenge
}

public struct ChallengeAccepted: Codable, Hashable, Sendable {
    public var gameRef: String
    public var you: Side
    public var rated: Bool
}

/// The body of `POST /api/challenges`.
public struct NewChallenge: Hashable, Sendable, Encodable {
    public enum Start: Hashable, Sendable {
        case start
        case legend(slug: String)
        case shared(code: String)
    }

    public var start: Start
    public var tc: TimeControl
    public var color: ColorChoice
    public var rated: Bool
    public var rematchOf: String?

    public init(start: Start, tc: TimeControl, color: ColorChoice, rated: Bool, rematchOf: String? = nil) {
        self.start = start
        self.tc = tc
        self.color = color
        self.rated = rated
        self.rematchOf = rematchOf
    }

    private enum Keys: String, CodingKey { case startFrom, positionSlug, sharedCode, tc, color, rated, rematchOf }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch start {
        case .start: try c.encode("start", forKey: .startFrom)
        case .legend(let slug):
            try c.encode("legend", forKey: .startFrom)
            try c.encode(slug, forKey: .positionSlug)
        case .shared(let code):
            try c.encode("shared", forKey: .startFrom)
            try c.encode(code, forKey: .sharedCode)
        }
        try c.encode(tc, forKey: .tc)
        try c.encode(color, forKey: .color)
        try c.encode(rated, forKey: .rated)
        try c.encodeIfPresent(rematchOf, forKey: .rematchOf)
    }
}

// MARK: - Shared positions

/// `GET /api/shared-positions/{code}`, the page behind `/s/{code}`.
public struct SharedPosition: Codable, Hashable, Sendable {
    public struct Sharer: Codable, Hashable, Sendable {
        public var displayName: String
        public var username: String?
        public var ref: String
    }

    public var code: String
    public var fen: String
    public var sideToMove: Side
    public var title: String?
    public var subtitle: String?
    public var themes: [String]
    public var note: String?
    /// Nil when the account is gone.
    public var sharer: Sharer?
    public var positionSlug: String?
    public var defaultTc: ClockSeconds
    public var imageVersion: Int
    public var createdAt: Date
}

public struct PositionShared: Codable, Hashable, Sendable {
    public var code: String
    public var url: String
}

/// The body of `POST /api/shared-positions`.
public struct NewSharedPosition: Hashable, Sendable, Encodable {
    public enum Source: Hashable, Sendable {
        /// A legend position.
        case position(slug: String)
        /// A position from a finished game of the person: the server reads the board from the game.
        case game(ref: String, ply: Int)
        case fen(String)
    }

    public var source: Source
    public var note: String?

    public init(_ source: Source, note: String? = nil) {
        self.source = source
        self.note = note
    }

    private enum Keys: String, CodingKey { case positionSlug, fen, sourceGameRef, sourcePly, note }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch source {
        case .position(let slug): try c.encode(slug, forKey: .positionSlug)
        case .fen(let fen): try c.encode(fen, forKey: .fen)
        case .game(let ref, let ply):
            try c.encode(ref, forKey: .sourceGameRef)
            try c.encode(ply, forKey: .sourcePly)
        }
        try c.encodeIfPresent(note, forKey: .note)
    }
}

// MARK: - Endpoints

extension APIRequest where Value == PlayHub {
    public static func playHub() -> Self { Self(.get, "/api/play/hub", access: .member, keepsCopy: true) }
}

extension APIRequest where Value == LegendResume {
    public static func legendResume(_ slug: String) -> Self {
        Self(.get, "/api/play/legend/\(slug.pathSegment)/resume", access: .member, cache: .none)
    }
}

extension APIRequest where Value == ChallengeCreated {
    public static func createChallenge(_ challenge: NewChallenge, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/challenges", body: challenge, access: .member, idempotencyKey: key, cache: .none)
    }
}

extension APIRequest where Value == Challenge {
    /// Public: the page of a link. Ask again every few seconds only while the socket is not live.
    public static func challenge(_ code: String) -> Self {
        Self(.get, "/api/challenges/\(code.pathSegment)", access: .open)
    }
}

extension APIRequest where Value == ChallengeAccepted {
    /// Safe to repeat: the second answer names the same game.
    public static func acceptChallenge(_ code: String) -> Self {
        Self(
            .post, "/api/challenges/\(code.pathSegment)/accept", access: .member, cache: .none,
            invalidates: ["/api/challenges/\(code.pathSegment)", "/api/play/hub"])
    }
}

extension APIRequest where Value == NoContent {
    public static func declineChallenge(_ code: String) -> Self {
        Self(.post, "/api/challenges/\(code.pathSegment)/decline", cache: .none, invalidates: ["/api/challenges/\(code.pathSegment)"])
    }

    /// The creator takes the challenge back.
    public static func cancelChallenge(_ code: String) -> Self {
        Self(.delete, "/api/challenges/\(code.pathSegment)", cache: .none, invalidates: ["/api/challenges/\(code.pathSegment)"])
    }

    public static func deleteSharedPosition(_ code: String) -> Self {
        Self(.delete, "/api/shared-positions/\(code.shareCode)", cache: .none, invalidates: ["/api/shared-positions/\(code.shareCode)"])
    }
}

extension APIRequest where Value == PositionShared {
    public static func sharePosition(_ position: NewSharedPosition, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/shared-positions", body: position, access: .member, idempotencyKey: key, cache: .none)
    }
}

extension APIRequest where Value == SharedPosition {
    public static func sharedPosition(_ code: String) -> Self {
        Self(.get, "/api/shared-positions/\(code.shareCode)", access: .open, cache: .maxAge(.seconds(300)))
    }
}
