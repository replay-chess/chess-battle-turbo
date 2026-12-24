import Foundation
import RCChess

// The public catalogue: legends, positions, openings, lessons (`packages/contracts/src/http/catalog.ts`). The same for
// everybody, so it is read without a token and cached for all.
//
// `version` is `Me.catalogVersion`. With it, an answer never changes, so the cache is used without asking the server.

public struct LegendCard: Codable, Hashable, Sendable, Identifiable {
    public enum Era: String, UnknownDecodable { case romantic, classical, soviet, modern, unknown }

    public struct Portrait: Codable, Hashable, Sendable {
        public var url96: String
        public var url256: String
        /// Must be shown where the portrait is shown large.
        public var credit: String
    }

    public var slug: String
    public var ref: String
    public var name: String
    public var initials: String
    /// "1936-1992"
    public var years: String
    public var living: Bool
    public var eraKey: Era?
    public var style: String?
    public var portrait: Portrait?
    public var positionsCount: Int
    public var lessonsCount: Int
    /// The position its "Play" button starts.
    public var playSlug: String?

    public var id: String { slug }
}

public struct CatalogArticle: Codable, Hashable, Sendable {
    public var slug: String
    public var title: String
}

public struct PositionCard: Codable, Hashable, Sendable, Identifiable {
    public var slug: String
    public var title: String
    public var white: String
    public var black: String
    public var event: String?
    public var year: Int?
    public var fen: String
    public var sideToMove: Side
    public var heroSide: Side
    public var themes: [String]
    public var blurb: String?
    public var tc: ClockSeconds
    /// VoiceOver's name of the board.
    public var label: String
    /// Not playable before this time.
    public var availableFrom: Date?

    public var id: String { slug }
}

public struct PositionDetail: Codable, Hashable, Sendable {
    public struct LegendRef: Codable, Hashable, Sendable {
        public var slug: String
        public var name: String
        public var living: Bool
    }

    public struct LegendRefs: Codable, Hashable, Sendable {
        public var white: LegendRef?
        public var black: LegendRef?
    }

    public var slug: String
    public var title: String?
    public var white: String
    public var black: String
    public var event: String?
    public var year: Int?
    public var fen: String
    public var sideToMove: Side
    public var heroSide: Side
    public var themes: [String]
    public var blurb: String?
    public var tc: ClockSeconds
    public var label: String
    public var availableFrom: Date?
    public var round: String?
    public var ecoCode: String?
    public var openingName: String?
    public var legendRefs: LegendRefs
    /// The moves before the position.
    public var prefixSans: String
    public var startPly: Int
    public var hasExplanation: Bool
    public var articles: [CatalogArticle]
}

/// `meta` of `GET /api/positions`.
public struct PositionsMeta: Codable, Hashable, Sendable {
    public struct Theme: Codable, Hashable, Sendable {
        public var key: String
        public var count: Int
    }
    public var nextCursor: String?
    public var themes: [Theme]
    /// "… positions arrive in March"
    public var hint: String?
}

extension APIResponse where Value == [PositionCard] {
    public var positions: PositionsMeta? { try? meta?.decode(PositionsMeta.self) }
}

/// Which positions: legend practice, the featured ones, or one legend's.
public enum PositionCollection: Hashable, Sendable {
    case legendPractice
    case featured
    case legend(slug: String)

    var rawValue: String {
        switch self {
        case .legendPractice: "legend-practice"
        case .featured: "featured"
        case .legend(let slug): "legend:\(slug)"
        }
    }
}

/// `GET /api/catalog/legends/{slug}`: a legend's page.
public struct LegendPage: Codable, Hashable, Sendable {
    public struct Lesson: Codable, Hashable, Sendable, Identifiable {
        public var slug: String
        public var title: String
        public var sub: String
        public var fen: String
        public var orient: Side
        public var id: String { slug }
    }

    public struct Position: Codable, Hashable, Sendable, Identifiable {
        public var position: PositionCard
        public var title: String
        public var id: String { position.slug }
    }

    public var card: LegendCard
    /// "Tal"
    public var short: String
    public var birthPlace: String?
    public var bio: String?
    public var themes: [String]
    @Lossy public var lessons: [Lesson]
    @Lossy public var positions: [Position]
    public var articles: [CatalogArticle]
}

public struct LessonBrief: Codable, Hashable, Sendable, Identifiable {
    public var slug: String
    public var title: String
    public var idea: String
    public var legendSlug: String
    public var legendName: String
    public var legendShort: String
    public var year: Int
    public var initials: String
    public var minutes: Int
    public var id: String { slug }
}

/// `GET /api/catalog/lessons`
public struct LessonCatalog: Codable, Hashable, Sendable {
    /// The first lessons to take, at most 5.
    @Lossy public var path: [LessonBrief]
    @Lossy public var lessons: [LessonBrief]
}

public struct OpeningCard: Codable, Hashable, Sendable, Identifiable {
    public var slug: String
    public var eco: String
    public var name: String
    /// "1.e4 c5"
    public var line: String
    /// The board part of a FEN.
    public var placement: String
    public var sideToMove: Side
    public var id: String { slug }
}

public struct OpeningPlies: Codable, Hashable, Sendable {
    public var san: [String]
    public var uci: [String]
    public var fens: [String]
}

public struct OpeningPage: Codable, Hashable, Sendable {
    public struct Legend: Codable, Hashable, Sendable {
        public var slug: String
        public var label: String
        public var initials: String
    }

    public var slug: String
    public var ref: String
    public var eco: String
    public var name: String
    /// "a" to "e"
    public var family: String
    public var line: String
    public var fen: String
    public var plies: OpeningPlies
    /// One per ply.
    public var ideas: [String?]
    public var userColor: Side
    public var explanationUrl: String?
    public var legends: [Legend]
    public var prose: [String]
}

/// An opening line to play from memory.
public struct OpeningDrill: Codable, Hashable, Sendable {
    public var slug: String
    public var eco: String
    public var name: String
    public var startFen: String
    public var userColor: Side
    public var plies: OpeningPlies
    public var ideas: [String?]
    public var intro: String
}

/// Every opening of one ECO letter, small: slug, ECO code, name, line.
public struct OpeningIndex: Codable, Hashable, Sendable {
    public struct Row: Codable, Hashable, Sendable, Identifiable {
        public var slug: String
        public var eco: String
        public var name: String
        public var line: String
        public var id: String { slug }

        public init(from decoder: any Decoder) throws {
            var c = try decoder.unkeyedContainer()
            slug = try c.decode(String.self)
            eco = try c.decode(String.self)
            name = try c.decode(String.self)
            line = try c.decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.unkeyedContainer()
            for s in [slug, eco, name, line] { try c.encode(s) }
        }
    }

    @Lossy public var rows: [Row]
}

// MARK: - Endpoints

extension APIRequest {
    /// Public data: with the current version it cannot change, without it an hour is fresh enough.
    fileprivate static func catalog(_ path: String, _ query: Query = [], version: String?) -> Self {
        Self(
            .get, path, query: query.with("v", version), access: .open, cache: .maxAge(version == nil ? .seconds(3600) : .seconds(30 * 86_400)),
            keepsCopy: true)
    }
}

extension APIRequest where Value == [LegendCard] {
    public static func legends(version: String? = nil) -> Self { catalog("/api/legends", version: version) }
}

extension APIRequest where Value == LegendPage {
    public static func legend(_ slug: String, version: String? = nil) -> Self {
        catalog("/api/catalog/legends/\(slug.pathSegment)", version: version)
    }
}

extension APIRequest where Value == LessonCatalog {
    public static func lessons(version: String? = nil) -> Self { catalog("/api/catalog/lessons", version: version) }
}

extension APIRequest where Value == [PositionCard] {
    /// `limit` is 1 to 50.
    public static func positions(
        _ collection: PositionCollection, theme: String? = nil, search: String? = nil, cursor: String? = nil, limit: Int = 20,
        version: String? = nil
    ) -> Self {
        catalog(
            "/api/positions",
            [("collection", collection.rawValue)].with("theme", theme).with("q", search).with("cursor", cursor).with("limit", limit),
            version: version)
    }
}

extension APIRequest where Value == PositionDetail {
    public static func position(_ slug: String, version: String? = nil) -> Self {
        catalog("/api/positions/\(slug.pathSegment)", version: version)
    }
}

extension APIRequest where Value == [OpeningCard] {
    /// `family` is "a" to "e".
    public static func openings(
        search: String? = nil, family: String? = nil, cursor: String? = nil, limit: Int = 48, version: String? = nil
    ) -> Self {
        catalog(
            "/api/openings", Query().with("q", search).with("family", family).with("cursor", cursor).with("limit", limit),
            version: version)
    }
}

extension APIRequest where Value == OpeningIndex {
    public static func openingIndex(family: String, version: String? = nil) -> Self {
        catalog("/api/openings/index", [("family", family.lowercased())], version: version)
    }
}

extension APIRequest where Value == OpeningPage {
    public static func opening(_ slug: String, version: String? = nil) -> Self {
        catalog("/api/openings/\(slug.pathSegment)", version: version)
    }
}
