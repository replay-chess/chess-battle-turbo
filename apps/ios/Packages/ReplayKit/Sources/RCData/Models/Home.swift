import Foundation
import RCChess

/// `GET /api/home`: the whole Home screen. `packages/contracts/src/http/home.ts`.
public struct Home: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case populated, unknown
        case newUser = "new_user"
    }

    public struct Greeting: Codable, Hashable, Sendable {
        public enum Part: String, UnknownDecodable { case morning, afternoon, evening, unknown }
        public var part: Part
        public var name: String
    }

    public struct Stats: Codable, Hashable, Sendable {
        public struct RatingLabel: Codable, Hashable, Sendable {
            public var headline: String
            public var week: String?
        }
        public var gamesThisWeek: Int
        public var ratingLabel: RatingLabel?
    }

    /// The big card: the game to go on with.
    public struct Continue: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case moments, clean, analysing, unknown }
        public struct Analysis: Codable, Hashable, Sendable {
            public var status: AnalysisStatus
            public var done: Int
            public var total: Int
        }

        public var kind: Kind
        public var gameRef: String
        public var fen: String
        public var orient: Side
        public var lastMove: MoveSquares?
        public var opponent: String
        public var opponentRating: Int?
        public var result: GameOutcome
        public var endMove: Int
        public var openingName: String?
        public var whenLabel: String
        public var keyMomentCount: Int
        public var accuracy: Int?
        public var analysis: Analysis
    }

    public struct StartHere: Codable, Hashable, Sendable {
        /// A web path; open it with the link router.
        public var href: String
        public var fen: String
        public var orient: Side
        public var title: String
        public var blurb: String
        public var ariaLabel: String
    }

    public struct Bank: Codable, Hashable, Sendable {
        public struct Theme: Codable, Hashable, Sendable {
            public var label: String
            public var n: Int
            public var source: String?
        }
        public struct Thumb: Codable, Hashable, Sendable, Identifiable {
            public var cardRef: String
            public var fen: String
            public var orient: Side
            public var label: String
            public var id: String { cardRef }
        }

        public var due: Int
        public var total: Int
        public var estMin: Int
        public var topTheme: Theme?
        @Lossy public var thumbs: [Thumb]
        public var nextBatch: NextBatch?
    }

    public struct Week: Codable, Hashable, Sendable {
        /// Seven days, Monday first.
        public var days: [Bool]
        public var games: Int
        public var puzzles: Int
        public var aria: String
    }

    public struct RecentGame: Codable, Hashable, Sendable, Identifiable {
        public var gameRef: String
        public var result: GameOutcome
        public var opponent: String
        public var opponentRating: Int?
        public var chip: String?
        public var dateLabel: String
        public var id: String { gameRef }
    }

    public struct Importing: Codable, Hashable, Sendable {
        public var provider: ChessProvider
        public var imported: Int
        public var total: Int?
        public var etaSec: Int?
    }

    public var serverNow: Date?
    public var state: State
    public var greeting: Greeting
    public var stats: Stats
    public var `continue`: Continue?
    public var startHere: StartHere?
    public var bank: Bank
    public var week: Week
    @Lossy public var recent: [RecentGame]
    public var `import`: Importing?
    public var hasLinkedAccount: Bool
}

extension APIRequest where Value == Home {
    public static func home() -> Self { Self(.get, "/api/home", access: .member, cache: .maxAge(.seconds(30)), keepsCopy: true) }
}

extension APIRequest where Value == MeBadges {
    public static func badges() -> Self { Self(.get, "/api/me/badges", access: .member, cache: .maxAge(.seconds(60)), keepsCopy: true) }
}
