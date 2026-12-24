import Foundation
import RCChess

// Games: `packages/contracts/src/http/games.ts`.

public enum GameStatus: String, UnknownDecodable {
    case waitingForOpponent = "WAITING_FOR_OPPONENT"
    case inProgress = "IN_PROGRESS"
    case completed = "COMPLETED"
    case aborted = "ABORTED"
    case cancelled = "CANCELLED"
    case expired = "EXPIRED"
    case unknown

    public var isOver: Bool { [.completed, .aborted, .cancelled, .expired].contains(self) }
}

/// One game over HTTP: the live state, the same JSON as on the socket, and what only HTTP tells about it.
///
/// `State` is `GameState` of RCRealtime, which owns the game's rules on this device:
///
///     let detail: GameDetail<GameState> = try await api.value(.game(ref))
public struct GameSnapshot<State: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
    public var state: State
    public var status: GameStatus
    public var watchable: Bool
    /// Milliseconds since 1970.
    public var updatedAt: Int
    /// The journal number of a computer game; the next checkpoint must be higher. 0 for live games.
    public var rev: Int
    /// Legend practice games only.
    public var legend: LegendGame?

    private enum CodingKeys: String, CodingKey { case status, watchable, updatedAt, rev, legend }

    public init(from decoder: any Decoder) throws {
        state = try State(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try c.decode(GameStatus.self, forKey: .status)
        watchable = try c.decode(Bool.self, forKey: .watchable)
        updatedAt = try c.decode(Int.self, forKey: .updatedAt)
        rev = try c.decode(Int.self, forKey: .rev)
        legend = try c.decodeIfPresent(LegendGame.self, forKey: .legend)
    }

    public func encode(to encoder: any Encoder) throws {
        try state.encode(to: encoder)
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(status, forKey: .status)
        try c.encode(watchable, forKey: .watchable)
        try c.encode(updatedAt, forKey: .updatedAt)
        try c.encode(rev, forKey: .rev)
        try c.encodeIfPresent(legend, forKey: .legend)
    }
}

/// The legend behind a practice game.
public struct LegendGame: Codable, Hashable, Sendable {
    public struct Ref: Codable, Hashable, Sendable {
        public var slug: String
        public var short: String
    }

    public var slug: String
    public var heroName: String
    public var opponentName: String
    public var heroSide: Side
    public var heroLiving: Bool
    public var legend: Ref?
    public var seriesNo: Int
    @Known public var entry: LegendEntry?
    public var next: SlugTitle?
    /// After the game only.
    public var reveal: LegendReveal?
}

public struct SlugTitle: Codable, Hashable, Sendable {
    public var slug: String
    public var title: String
}

/// What the legend played, told after a legend practice game.
public struct LegendReveal: Codable, Hashable, Sendable {
    public enum Teaser: String, UnknownDecodable {
        case found, different, graded, unknown
        case otherSide = "other_side"
    }

    public var foundLegendMove: Bool?
    public var legendMoveSan: String?
    public var userFirstSan: String?
    public var legendMateMove: Int?
    public var teaserKey: Teaser
    public var next: SlugTitle?
}

/// `GET /api/games/{ref}`
public struct GameDetail<State: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
    public struct Rating: Codable, Hashable, Sendable {
        public var pool: TimeClass
        public var before: Int
        public var after: Int
        public var delta: Int
        public var provisional: Bool
    }

    public var snapshot: GameSnapshot<State>
    /// After a rated game.
    public var ratings: BySide<Rating>?
    /// The two played too often today, so the game did not count.
    public var pairCapped: Bool
    public var positionSlug: String?
}

/// Where a new game starts.
public enum GameStart: Hashable, Sendable, Encodable {
    case initial
    case randomPosition
    case legend(ref: String)
    case position(ref: String)
    case opening(ref: String)
    /// Legend practice from a catalogue position.
    case legendPosition(slug: String)
    /// A shared position, `/s/{code}`.
    case shared(code: String)

    private enum Keys: String, CodingKey { case kind, legendRef, positionRef, openingRef, slug, code }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .initial: try c.encode("initial", forKey: .kind)
        case .randomPosition: try c.encode("random_position", forKey: .kind)
        case .legend(let ref):
            try c.encode("legend", forKey: .kind)
            try c.encode(ref, forKey: .legendRef)
        case .position(let ref):
            try c.encode("position", forKey: .kind)
            try c.encode(ref, forKey: .positionRef)
        case .opening(let ref):
            try c.encode("opening", forKey: .kind)
            try c.encode(ref, forKey: .openingRef)
        case .legendPosition(let slug):
            try c.encode("legend_position", forKey: .kind)
            try c.encode(slug, forKey: .slug)
        case .shared(let code):
            try c.encode("shared", forKey: .kind)
            try c.encode(code, forKey: .code)
        }
    }
}

/// The body of `POST /api/games`: a game against the computer or a legend practice game.
public struct NewGame: Hashable, Sendable, Encodable {
    public enum Mode: String, Codable, Sendable {
        case bot = "BOT"
        case legend = "LEGEND_BOT"
    }

    public enum Color: String, Codable, Sendable {
        case white = "w"
        case black = "b"
        case random
        /// The side the position is about.
        case auto
    }

    public enum Reason: String, Codable, Sendable { case new, rematch, restart, next }

    public var mode: Mode
    public var start: GameStart
    public var color: Color
    public var botElo: Int?
    /// Nil is a game without a clock.
    public var tc: ClockSeconds?
    public var parentGameRef: String?
    public var reason: Reason
    /// Legend games only.
    public var entry: LegendEntry?

    public init(
        mode: Mode = .bot, start: GameStart, color: Color = .auto, botElo: Int? = nil, tc: ClockSeconds?,
        parentGameRef: String? = nil, reason: Reason = .new, entry: LegendEntry? = nil
    ) {
        self.mode = mode
        self.start = start
        self.color = color
        self.botElo = botElo
        self.tc = tc
        self.parentGameRef = parentGameRef
        self.reason = reason
        self.entry = entry
    }

    private enum Keys: String, CodingKey { case mode, start, color, botElo, tc, parentGameRef, reason, entry }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(mode, forKey: .mode)
        try c.encode(start, forKey: .start)
        try c.encode(color, forKey: .color)
        try c.encodeIfPresent(botElo, forKey: .botElo)
        // Left out means ten minutes, so "no clock" is an explicit null.
        try c.encode(tc, forKey: .tc)
        try c.encodeIfPresent(parentGameRef, forKey: .parentGameRef)
        try c.encode(reason, forKey: .reason)
        try c.encodeIfPresent(entry, forKey: .entry)
    }
}

public struct GameAssists: Codable, Hashable, Sendable {
    public var hints: Int
    public var undos: Int

    public init(hints: Int = 0, undos: Int = 0) {
        self.hints = hints
        self.undos = undos
    }
}

/// The body of `POST /api/games/{ref}/checkpoint`: the moves of a computer game so far.
public struct GameCheckpoint: Codable, Hashable, Sendable {
    public var rev: Int
    /// UCI, from the start position.
    public var moves: [String]
    public var clocksMs: [Int]
    public var assists: GameAssists

    public init(rev: Int, moves: [String], clocksMs: [Int], assists: GameAssists) {
        self.rev = rev
        self.moves = moves
        self.clocksMs = clocksMs
        self.assists = assists
    }
}

/// The body of `POST /api/games/{ref}/complete`: a finished computer game.
public struct GameCompletion: Codable, Hashable, Sendable {
    public enum Result: String, Codable, Sendable {
        case white = "w"
        case black = "b"
        case draw, aborted
    }

    public var rev: Int
    public var moves: [String]
    public var clocksMs: [Int]
    public var result: Result
    public var method: EndMethod
    public var assists: GameAssists
    /// Milliseconds since 1970.
    public var endedAtClient: Int
    public var finalClocksMs: BySide<Int>?

    public init(
        rev: Int, moves: [String], clocksMs: [Int], result: Result, method: EndMethod, assists: GameAssists,
        endedAtClient: Int, finalClocksMs: BySide<Int>? = nil
    ) {
        self.rev = rev
        self.moves = moves
        self.clocksMs = clocksMs
        self.result = result
        self.method = method
        self.assists = assists
        self.endedAtClient = endedAtClient
        self.finalClocksMs = finalClocksMs
    }
}

/// The answer of `POST /api/games/{ref}/complete`.
public struct GameCompleted: Codable, Hashable, Sendable {
    public enum Outcome: String, UnknownDecodable {
        case white = "WHITE"
        case black = "BLACK"
        case draw = "DRAW"
        case none = "NONE"
        case unknown
    }

    public struct Analysis: Codable, Hashable, Sendable {
        public var status: AnalysisStatus
        public var etaSec: Int?
    }

    public var status: GameStatus
    public var outcome: Outcome
    @Known public var method: EndMethod?
    public var analysis: Analysis
    public var comparison: LegendSummary?
    public var legend: LegendReveal?
}

/// The comparison with the legend's game, on the game-over card and in the review.
public struct LegendSummary: Codable, Hashable, Sendable {
    public struct Divergence: Codable, Hashable, Sendable {
        public var ply: Int
        public var moveLabel: String
        public var userSan: String
        public var legendSan: String
        public var by: DivergedBy
    }

    public struct Row: Codable, Hashable, Sendable {
        public var n: String
        public var yours: String
        public var legend: String
        public var mark: LineMark
    }

    public var status: ComparisonStatus
    public var legendName: String
    public var legendResult: LegendResult
    public var matched: Int
    public var compared: Int
    public var divergence: Divergence?
    public var rows: [Row]
    public var outcomeLine: String
    public var compareHref: String
    public var replayHref: String?
}

public enum DivergedBy: String, UnknownDecodable { case user, opponent, unknown }

public enum LineMark: String, UnknownDecodable { case match, split, none, unknown }

public enum ComparisonStatus: String, UnknownDecodable {
    case narrating, ready, failed, unknown
    case factsReady = "facts_ready"
}

public enum LegendResult: String, UnknownDecodable {
    case draw, unknown
    case whiteWon = "white_won"
    case blackWon = "black_won"
}

// MARK: - The archive

/// One row of My Games and of a player's games.
public struct GameRow: Codable, Hashable, Sendable, Identifiable {
    public struct Opponent: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable { case member, bot, external, legend, unknown }
        public var name: String
        public var rating: Int?
        public var kind: Kind
        public var provisional: Bool?
    }

    public struct Clock: Codable, Hashable, Sendable {
        public var label: String
        public var timeClass: TimeClass?
    }

    public var ref: String
    public var color: Side
    public var result: GameOutcome
    public var opponent: Opponent
    public var headline: String?
    public var opening: OpeningName?
    public var positionTitle: String?
    public var tc: Clock
    public var playedAt: Date
    public var playedAtLabel: String
    public var ratingDelta: Int?
    public var source: GameSource
    public var finalFen: String
    public var analysisStatus: AnalysisStatus
    public var momentsCount: Int
    public var accuracy: Int?
    public var hasComparison: Bool

    public var id: String { ref }
}

/// `meta` of `GET /api/me/games`. The totals come on the first page only.
public struct GamesPageMeta: Codable, Hashable, Sendable {
    public struct Counts: Codable, Hashable, Sendable {
        public var all: Int
        public var replay: Int?
        public var chesscom: Int?
        public var lichess: Int?
    }

    public struct Selected: Codable, Hashable, Sendable {
        public var row: GameRow
        public var inFilter: Bool
    }

    public var nextCursor: String?
    public var filteredTotal: Int?
    public var counts: Counts?
    /// The game named by `selected:`, and whether the filter shows it.
    public var selected: Selected?
}

extension APIResponse where Value == [GameRow] {
    public var games: GamesPageMeta? { try? meta?.decode(GamesPageMeta.self) }
}

/// The answer of `POST /api/me/games/review-batch`.
public struct ReviewBatch: Codable, Hashable, Sendable {
    public struct Skipped: Codable, Hashable, Sendable {
        public enum Reason: String, UnknownDecodable {
            case unknown
            case notPlayer = "not_player"
            case notFinished = "not_finished"
            case inProgress = "in_progress"
            case tooShort = "too_short"
        }
        public var ref: String
        public var reason: Reason
    }

    public var queued: Int
    public var alreadyDone: Int
    public var skipped: [Skipped]
}

// MARK: - Endpoints

/// The answer of `POST /api/games`.
public struct CreatedGame<State: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
    public var game: GameSnapshot<State>
}

extension APIRequest {
    public static func createGame<State>(_ game: NewGame, key: String = .idempotencyKey()) -> Self where Value == CreatedGame<State> {
        Self(
            .post, "/api/games", body: game, access: .member, idempotencyKey: key, cache: .none,
            invalidates: ["/api/me/games", "/api/home", "/api/play/"])
    }

    public static func game<State>(_ ref: String) -> Self where Value == GameDetail<State> {
        Self(.get, "/api/games/\(ref.pathSegment)")
    }
}

extension APIRequest where Value == GameCompleted {
    /// Safe to repeat: the same body gives the same answer.
    public static func completeGame(_ ref: String, _ completion: GameCompletion) -> Self {
        Self(
            .post, "/api/games/\(ref.pathSegment)/complete", body: completion, cache: .none,
            invalidates: ["/api/games/\(ref.pathSegment)", "/api/me/games", "/api/home", "/api/review/\(ref.pathSegment)"])
    }
}

extension APIRequest where Value == [GameRow] {
    /// My Games. `limit` 0 answers the counts only. `selected` asks whether one game is in the filter.
    public static func myGames(_ filter: GamesFilter = GamesFilter(), cursor: String? = nil, limit: Int = 30, selected: String? = nil) -> Self {
        Self(
            .get, "/api/me/games",
            query: filter.apiQuery.with("cursor", cursor).with("limit", limit).with("sel", selected),
            cache: cursor == nil ? .maxAge(.seconds(60)) : .revalidate, keepsCopy: cursor == nil)
    }
}

extension APIRequest where Value == ReviewBatch {
    /// 1 to 50 games.
    public static func reviewGames(_ refs: [String], key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/me/games/review-batch", body: ["refs": refs], access: .member, idempotencyKey: key, cache: .none, invalidates: ["/api/me/games"])
    }
}

extension APIRequest where Value == NoContent {
    /// Saves a running computer game.
    public static func checkpoint(_ ref: String, _ checkpoint: GameCheckpoint) -> Self {
        Self(.post, "/api/games/\(ref.pathSegment)/checkpoint", body: checkpoint, cache: .none, invalidates: ["/api/games/\(ref.pathSegment)"])
    }
}

extension APIRequest where Value == Data {
    public static func gamePGN(_ ref: String) -> Self {
        Self(.get, "/api/games/\(ref.pathSegment)/pgn", access: .member, cache: .none)
    }

    /// All games (nil), or up to 500 of them, as one PGN file.
    public static func exportPGN(_ refs: [String]? = nil) -> Self {
        Self(
            .get, "/api/me/games/export.pgn", query: refs.map { [("refs", $0.joined(separator: ","))] } ?? [("all", "1")],
            access: .member, cache: .none, timeout: .seconds(60))
    }
}

extension GamesFilter {
    var apiQuery: [(name: String, value: String)] {
        let results = Result.allCases.filter(results.contains).map(\.rawValue).joined(separator: ",")
        let speeds = Speed.allCases.filter(speeds.contains).map(\.rawValue).joined(separator: ",")
        return Query()
            .with("q", search)
            .with("result", results.isEmpty ? nil : results)
            .with("tc", speeds.isEmpty ? nil : speeds)
            .with("moments", momentsOnly ? "1" : nil)
            .with("source", source?.rawValue)
            .with("tournament", tournament)
    }
}
