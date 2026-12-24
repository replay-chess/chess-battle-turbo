import Foundation
import RCChess

/// `GET /api/train/weakness`: the weakness profile. `packages/contracts/src/http/weakness.ts`.
public struct WeaknessProfile: Codable, Hashable, Sendable {
    public enum Status: String, UnknownDecodable { case insufficient, computing, ready, failed, unknown }

    /// The speeds the profile can be made from.
    public enum Speed: String, UnknownDecodable, CaseIterable {
        case bullet = "BULLET"
        case blitz = "BLITZ"
        case rapid = "RAPID"
        case classical = "CLASSICAL"
        case unknown

        public static let allCases: [Speed] = [.bullet, .blitz, .rapid, .classical]
    }

    public struct Scope: Codable, Hashable, Sendable {
        public var timeClasses: [Speed]
        public var since: Date
        /// 3, 6 or 12.
        public var months: Int
        public var maxGames: Int
    }

    public struct Games: Codable, Hashable, Sendable {
        public var analysed: Int
        public var inScope: Int
        public var pending: Int
        public var required: Int
        public var preliminaryFrom: Int
    }

    public struct Progress: Codable, Hashable, Sendable {
        public struct Step: Codable, Hashable, Sendable {
            public enum Key: String, UnknownDecodable { case `import`, grade, patterns, compare, unknown }
            public enum State: String, UnknownDecodable { case done, run, wait, unknown }
            public var key: Key
            public var label: String
            public var pct: Int
            public var state: State
        }

        public var pct: Int
        public var etaSec: Int?
        public var stalled: Bool
        public var orphaned: Bool
        public var analysed: Int
        public var target: Int
        public var steps: [Step]
    }

    public struct Updating: Codable, Hashable, Sendable { public var newGames: Int }

    /// The players this person is compared with.
    public struct Band: Codable, Hashable, Sendable {
        public var min: Int
        public var max: Int
        public var label: String
        public var source: String
    }

    public struct Headline: Codable, Hashable, Sendable {
        public var text: String
        public var short: String
        public var verified: Bool
    }

    public enum ListMode: String, UnknownDecodable {
        case unknown
        case versusBand = "vs_band"
        case ownOnly = "own_only"
        case mostFrequent = "most_frequent"
    }

    public struct Row: Codable, Hashable, Sendable, Identifiable {
        public enum Unit: String, UnknownDecodable {
            case per100, unknown
            case per100UnderOneMinute = "per100_under1min"
        }
        public enum Trend: String, UnknownDecodable { case worse, same, better, unknown }

        public struct Example: Codable, Hashable, Sendable {
            public var fen: String
            public var orient: Side
            public var mistakeRef: String
        }

        public struct Lesson: Codable, Hashable, Sendable {
            public var slug: String
            public var title: String
            public var sub: String
        }

        public var rank: Int
        public var pattern: String
        public var slug: String
        public var label: String
        /// "hanging pieces", for a sentence.
        public var noun: String?
        public var unit: Unit
        public var you: Double
        public var band: Double?
        public var trend: Trend
        public var trendLabel: String
        public var events: Int
        public var `where`: String
        public var example: Example?
        public var inBank: Int
        public var matchable: Bool
        public var lesson: Lesson?

        public var id: String { pattern }
    }

    public struct Preliminary: Codable, Hashable, Sendable {
        public var pattern: String
        public var label: String
        public var seenIn: Int
        public var of: Int
    }

    public struct PlanRow: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case drill, puzzles, lesson, unknown }
        public var kind: Kind
        public var label: String
        public var sub: String
        public var href: String
    }

    public struct Breakdown: Codable, Hashable, Sendable {
        public struct Phase: Codable, Hashable, Sendable {
            public struct Row: Codable, Hashable, Sendable {
                @Known public var phase: GamePhase?
                public var label: String
                public var you: Int?
                public var band: Int?
            }
            public var sentence: String
            public var rows: [Row]
        }

        public struct Clock: Codable, Hashable, Sendable {
            public struct Bucket: Codable, Hashable, Sendable {
                /// "gt5", "2to5", "1to2", "lt1"
                public var key: String
                public var label: String
                public var per100: Double?
                public var moves: Int
            }
            public var sentence: String
            public var ariaLabel: String
            public var buckets: [Bucket]
        }

        public struct Opening: Codable, Hashable, Sendable {
            public enum Note: String, UnknownDecodable {
                case unknown
                case mostPlayed = "most_played"
                case mostPointsLost = "most_points_lost"
                case bestScore = "best_score"
            }
            public var family: String
            public var ecoRange: String
            public var games: Int
            public var scorePct: Int
            public var note: Note?
        }

        public var phase: Phase
        public var clock: Clock?
        public var openings: [Opening]
        public var strengths: [String]
    }

    public struct Offers: Codable, Hashable, Sendable {
        public struct Bullet: Codable, Hashable, Sendable { public var bulletGames: Int }
        public var includeBullet: Bullet?
    }

    public struct Failure: Codable, Hashable, Sendable {
        public var code: String
        public var retryable: Bool
    }

    public var v: Int
    public var status: Status
    public var scope: Scope
    public var scopeLabel: String
    public var scopeLabelShort: String
    public var games: Games
    public var progress: Progress?
    /// New games are being added to a profile that is already there.
    public var updating: Updating?
    public var band: Band?
    public var rating: Int?
    public var headline: Headline?
    public var listMode: ListMode
    @Lossy public var top: [Row]
    @Lossy public var more: [Row]
    @Lossy public var preliminary: [Preliminary]
    @Lossy public var weekPlan: [PlanRow]
    public var breakdown: Breakdown?
    public var offers: Offers
    public var failure: Failure?
    public var version: Int
    public var seenVersion: Int
    public var algoVersion: Int
    public var computedAt: Date?
    public var snapshotKey: String?
}

public struct WeaknessRecompute: Codable, Hashable, Sendable {
    public var status: String
    public var queuedAt: Date
    public var scopeChanged: Bool
}

extension APIRequest where Value == WeaknessProfile {
    public static func weakness() -> Self { Self(.get, "/api/train/weakness", access: .member, cache: .revalidate, keepsCopy: true) }
}

extension APIRequest where Value == WeaknessRecompute {
    /// `months` is 3, 6 or 12. Nil keeps the scope of the profile.
    public static func recomputeWeakness(speeds: [WeaknessProfile.Speed]? = nil, months: Int? = nil) -> Self {
        Self(
            .post, "/api/train/weakness/recompute", body: RecomputeWeaknessBody(timeClasses: speeds, months: months), access: .member, cache: .none,
            invalidates: ["/api/train/weakness"])
    }
}

extension APIRequest where Value == NoContent {
    /// Clears the "new profile" dot.
    public static func weaknessSeen(version: Int) -> Self {
        Self(
            .post, "/api/train/weakness/seen", body: ["version": version], access: .member, cache: .none,
            invalidates: ["/api/train/weakness", "/api/me/badges"])
    }
}

// MARK: - Bodies

private struct RecomputeWeaknessBody: Encodable {
    var timeClasses: [WeaknessProfile.Speed]?
    var months: Int?
}
