import Foundation
import RCChess

// The AI coach: `packages/contracts/src/http/coach.ts`, docs/native/analysis/08 §13.

public enum CoachScope: String, UnknownDecodable { case game, general, unknown }

/// How many questions are left.
public struct CoachQuota: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable { case ok, low, reached, ended, unknown }
    public enum Scope: String, UnknownDecodable { case day, month, trial, cost, unknown }
    public enum Period: String, UnknownDecodable { case month, trial, unknown }

    public var state: State
    /// Which limit is near or reached.
    public var scope: Scope?
    public var period: Period
    public var remainingToday: Int
    public var remainingPeriod: Int
    public var resetsAt: Date
    public var label: String
}

/// A line of the engine, as the coach shows it.
public struct CoachLine: Codable, Hashable, Sendable {
    public var fen: String
    public var moveNo: Int
    public var sideToMove: Side
    public var san: [String]
    public var uci: [String]
    public var evalText: String
}

public struct CoachCheck: Codable, Hashable, Sendable {
    public enum Source: String, UnknownDecodable { case game, engine, tool, whatif, unknown }
    public var san: String
    public var source: Source
}

/// Arrows, squares and a playable line that belong to an answer.
public struct CoachAnnotation: Codable, Hashable, Sendable {
    public struct Arrow: Codable, Hashable, Sendable {
        public enum Tone: String, UnknownDecodable {
            case neutral, bad, unknown
            case best = "pv-1"
            case second = "pv-2"
        }
        public var from: String
        public var to: String
        public var tone: Tone
    }

    public struct Line: Codable, Hashable, Sendable {
        public var fen: String
        public var san: [String]
        public var uci: [String]
    }

    @Lossy public var arrows: [Arrow]
    public var squares: [String]
    public var line: Line?
}

/// The answer that needs no language model.
public struct CoachFallback: Codable, Hashable, Sendable {
    public enum Reason: String, UnknownDecodable {
        case unverified, timeout, upstream, refusal, paused, unknown
        case engineUnavailable = "engine_unavailable"
    }
    public var reason: Reason
    public var text: String
    public var engineLine: CoachLine?
}

public struct CoachMessage: Codable, Hashable, Sendable, Identifiable {
    public enum Role: String, UnknownDecodable { case user, coach, unknown }
    public enum Kind: String, UnknownDecodable { case chip, typed, whatif, explain, unknown }
    public enum Status: String, UnknownDecodable { case streaming, complete, fallback, failed, aborted, unknown }
    public enum Rating: String, UnknownDecodable { case up, down, unknown }

    public struct Sentence: Codable, Hashable, Sendable {
        public var t: String
        /// Checked by the engine.
        public var v: Bool
        public var c: [CoachCheck]?
    }

    public var ref: String
    public var role: Role
    public var kind: Kind
    public var status: Status
    public var ply: Int?
    /// What the person asked.
    public var text: String?
    /// What the coach answered.
    public var sentences: [Sentence]
    public var verified: Bool
    public var fallback: CoachFallback?
    public var annotations: CoachAnnotation?
    public var rating: Rating?
    public var createdAt: Date
    public var retryable: Bool?

    public var id: String { ref }
}

public struct CoachSuggestion: Codable, Hashable, Sendable, Identifiable {
    public var key: String
    public var label: String
    public var id: String { key }
}

/// The board beside the coach at one ply.
public struct CoachPlyView: Codable, Hashable, Sendable {
    public struct Position: Codable, Hashable, Sendable {
        public struct Move: Codable, Hashable, Sendable {
            public var from: String
            public var to: String
            public var san: String
        }
        public var fen: String
        public var sideToMove: Side
        public var orient: Side
        public var lastMove: Move?
        public var label: String
    }

    public struct Explain: Codable, Hashable, Sendable {
        public var ply: Int
        public var san: String
        public var judgement: String
        public var label: String
        public var question: String
        /// The explanation is stored: it costs no question.
        public var cached: Bool
    }

    public struct Starter: Codable, Hashable, Sendable { public var sentences: [String] }

    public var ply: Int
    public var position: Position
    public var explain: Explain?
    public var starter: Starter?
    @Lossy public var suggestions: [CoachSuggestion]
    public var engineLine: CoachLine?
}

/// `GET /api/coach/context`: everything to open the coach.
public struct CoachContext: Codable, Hashable, Sendable {
    public struct Thread: Codable, Hashable, Sendable {
        public var ref: String
        public var title: String
    }

    public struct Game: Codable, Hashable, Sendable {
        public var ref: String
        public var opponentName: String
        public var userName: String?
        public var userRating: Int?
        public var opponentRating: Int?
        public var userRatingLabel: String?
        public var opponentRatingLabel: String?
        public var userColor: Side
        public var result: String
        public var openingName: String?
    }

    public struct LatestGame: Codable, Hashable, Sendable {
        public var opponentName: String
        public var userName: String?
        public var userRating: Int?
        public var opponentRating: Int?
        public var userRatingLabel: String?
        public var opponentRatingLabel: String?
        public var userColor: Side
    }

    public struct Analysis: Codable, Hashable, Sendable {
        public var status: AnalysisStatus
        public var gradedPlies: Int
        public var totalPlies: Int
    }

    public struct Limits: Codable, Hashable, Sendable { public var questionMaxChars: Int }

    public var scope: CoachScope
    public var thread: Thread?
    /// Oldest first.
    @Lossy public var messages: [CoachMessage]
    /// For older messages.
    public var nextCursor: String?
    public var game: Game?
    public var latestGame: LatestGame?
    public var analysis: Analysis
    public var quota: CoachQuota
    public var limits: Limits
    public var plyView: CoachPlyView?
}

public struct CoachMessagePage: Codable, Hashable, Sendable {
    @Lossy public var items: [CoachMessage]
    public var nextCursor: String?
}

public struct CoachSuggestions: Codable, Hashable, Sendable {
    @Lossy public var suggestions: [CoachSuggestion]
}

public struct CoachHint: Codable, Hashable, Sendable {
    public var text: String
    public var verified: Bool
    public var highlight: [String]
}

/// The body of `POST /api/coach/messages`. `clientId` names the question: the same body again gets the same answer and is
/// counted once.
public struct CoachQuestion: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Hashable, Sendable { case chip, typed, whatif, explain }

    /// Lower case.
    public var clientId: String
    public var scope: CoachScope
    public var threadRef: String?
    /// Needed in `game` scope, with `ply`.
    public var gameRef: String?
    public var ply: Int?
    public var kind: Kind
    /// The suggestion's `key`.
    public var chipKey: String?
    public var question: String
    public var whatIfUci: String?

    public init(
        clientId: UUID = UUID(), scope: CoachScope, threadRef: String? = nil, gameRef: String? = nil, ply: Int? = nil, kind: Kind,
        chipKey: String? = nil, question: String, whatIfUci: String? = nil
    ) {
        self.clientId = clientId.uuidString.lowercased()
        self.scope = scope
        self.threadRef = threadRef
        self.gameRef = gameRef
        self.ply = ply
        self.kind = kind
        self.chipKey = chipKey
        self.question = question
        self.whatIfUci = whatIfUci
    }
}

/// One event of an answer that is being written.
public enum CoachStreamEvent: Hashable, Sendable {
    public struct Meta: Codable, Hashable, Sendable {
        public enum Model: String, UnknownDecodable { case llm, stored, template, unknown }
        public var threadRef: String
        public var userMessageRef: String
        public var coachMessageRef: String
        public var model: Model
        /// The same answer as before, not counted again.
        public var replay: Bool
    }

    public struct Status: Codable, Hashable, Sendable {
        public enum Phase: String, UnknownDecodable { case thinking, engine, writing, rechecking, unknown }
        public var phase: Phase
        public var label: String?
    }

    public struct Sentence: Codable, Hashable, Sendable {
        /// Counts from 0; it must equal the number of sentences already held.
        public var i: Int
        public var text: String
        public var verified: Bool
        public var checks: [CoachCheck]
    }

    public struct Retract: Codable, Hashable, Sendable {
        /// Sentences from this index on are taken back.
        public var fromIndex: Int
        public var reason: String
    }

    public struct Done: Codable, Hashable, Sendable {
        public var verified: Bool
        /// It used up a question.
        public var counted: Bool
        public var truncated: Bool
        public var stopped: Bool
    }

    public struct Failure: Codable, Hashable, Sendable {
        /// "upstream_error", "upstream_timeout", "internal"
        public var code: String
        public var retryable: Bool
    }

    case meta(Meta)
    case status(Status)
    case sentence(Sentence)
    /// `index` is the sentence it belongs to.
    case annotation(CoachAnnotation, index: Int)
    case retract(Retract)
    case fallback(CoachFallback)
    case quota(CoachQuota)
    /// The last event.
    case done(Done)
    /// The last event.
    case failed(Failure)

    public var isTerminal: Bool {
        switch self {
        case .done, .failed: true
        default: false
        }
    }

    /// Nil for an event this build does not know.
    public init?(_ event: ServerSentEvent) throws {
        func read<T: Decodable>(_ type: T.Type) throws -> T { try JSONDecoder.rc().decode(type, from: Data(event.data.utf8)) }
        switch event.event {
        case "meta": self = .meta(try read(Meta.self))
        case "status": self = .status(try read(Status.self))
        case "sentence": self = .sentence(try read(Sentence.self))
        case "annotation":
            struct Index: Decodable { var i: Int }
            self = .annotation(try read(CoachAnnotation.self), index: try read(Index.self).i)
        case "retract": self = .retract(try read(Retract.self))
        case "fallback": self = .fallback(try read(CoachFallback.self))
        case "quota": self = .quota(try read(CoachQuota.self))
        case "done": self = .done(try read(Done.self))
        case "error": self = .failed(try read(Failure.self))
        default: return nil
        }
    }
}

public enum CoachFeedbackReason: String, Codable, Hashable, Sendable, CaseIterable {
    case unclear, other
    case wrongMove = "wrong_move"
    case wrongEval = "wrong_eval"
}

// MARK: - Endpoints

private let coachCaches = ["/api/coach/"]

extension APIRequest where Value == CoachContext {
    /// Without a ply the server chooses the moment to open on.
    public static func coachContext(game ref: String, ply: Int? = nil, explain: Bool = false) -> Self {
        Self(
            .get, "/api/coach/context",
            query: [("scope", "game"), ("gameRef", ref)].with("ply", ply).with("view", ply == nil ? "1" : nil)
                .with("explain", explain ? "1" : nil),
            access: .member, cache: .maxAge(.seconds(60)), keepsCopy: true)
    }

    /// The conversation without a game. With a ply it shows the latest game there.
    public static func generalCoachContext(ply: Int? = nil) -> Self {
        Self(
            .get, "/api/coach/context", query: [("scope", "general")].with("ply", ply).with("view", ply == nil ? "1" : nil),
            access: .member, cache: .maxAge(.seconds(60)), keepsCopy: true)
    }
}

extension APIRequest where Value == CoachMessagePage {
    public static func olderCoachMessages(thread ref: String, before cursor: String, limit: Int = 20) -> Self {
        Self(
            .get, "/api/coach/threads/\(ref.pathSegment)/messages", query: [("before", cursor)].with("limit", limit), access: .member,
            cache: .none)
    }
}

extension APIRequest where Value == CoachMessage {
    /// One message, to recover an answer whose stream broke.
    public static func coachMessage(_ ref: String) -> Self {
        Self(.get, "/api/coach/messages/\(ref.pathSegment)", access: .member, cache: .none)
    }
}

extension APIRequest where Value == CoachSuggestions {
    public static func coachSuggestions() -> Self {
        Self(.get, "/api/coach/suggestions", query: [("scope", "general")], access: .member, cache: .maxAge(.seconds(600)))
    }
}

extension APIRequest where Value == CoachHint {
    /// `level` is 1 or 2; `pv` is the engine's line, UCI.
    public static func coachHint(fen: String, level: Int, best: String, pv: [String]) -> Self {
        Self(.post, "/api/coach/hint", body: CoachHintBody(fen: fen, level: level, bestUci: best, pv: pv), access: .member, cache: .none)
    }
}

extension APIRequest where Value == NoContent {
    public static func rateCoachMessage(_ ref: String, up: Bool, reason: CoachFeedbackReason? = nil, note: String? = nil) -> Self {
        Self(
            .post, "/api/coach/messages/\(ref.pathSegment)/feedback", body: RateCoachMessageBody(rating: up ? "up" : "down", reason: reason, note: note),
            access: .member, cache: .none, invalidates: coachCaches)
    }

    /// `id` is the coach message's ref, or the question's `clientId` before the first event.
    static func stopCoach(_ id: String) -> Self {
        Self(.post, "/api/coach/messages/\(id.pathSegment)/stop", cache: .none, invalidates: coachCaches)
    }
}

extension APIRequest where Value == ServerSentEvent {
    static func askCoach(_ question: CoachQuestion) -> Self {
        Self(.post, "/api/coach/messages", body: question, access: .member, cache: .none, invalidates: coachCaches)
    }

    static func retryCoach(_ ref: String) -> Self {
        Self(.post, "/api/coach/messages/\(ref.pathSegment)/retry", body: EmptyBody(), access: .member, cache: .none, invalidates: coachCaches)
    }
}

// MARK: - Bodies

private struct CoachHintBody: Encodable {
    var fen: String
    var level: Int
    var bestUci: String
    var pv: [String]
}

private struct RateCoachMessageBody: Encodable {
    var rating: String
    var reason: CoachFeedbackReason?
    var note: String?
}
