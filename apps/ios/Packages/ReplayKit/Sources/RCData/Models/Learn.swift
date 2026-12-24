import Foundation
import RCChess

// Lessons and opening drills: `packages/contracts/src/http/learn.ts`, docs/native/analysis/09.

public enum LessonState: String, UnknownDecodable {
    case completed, unknown
    case notStarted = "not_started"
    case inProgress = "in_progress"
}

/// How a checkpoint was solved.
public enum CheckpointResult: String, UnknownDecodable {
    case hint, shown, unknown
    case firstTry = "first_try"
    case afterWrong = "after_wrong"
}

/// `GET /api/learn/progress`
public struct LessonProgress: Codable, Hashable, Sendable {
    public struct Lesson: Codable, Hashable, Sendable {
        public var slug: String
        public var status: LessonState
        public var bestStars: Int
    }

    public struct Legend: Codable, Hashable, Sendable {
        public var legendSlug: String
        public var legendShort: String
        public var done: Int
        public var total: Int
        public var nextSlug: String?
        public var lessons: [Lesson]
    }

    @Lossy public var legends: [Legend]
}

/// `GET /api/learn/lessons/{slug}`: the whole lesson, playable offline.
public struct LessonDetail: Codable, Hashable, Sendable {
    public var lesson: LessonPayload
    /// Nil = never opened.
    public var progress: LessonRun?
}

public struct LessonPayload: Codable, Hashable, Sendable {
    public struct Legend: Codable, Hashable, Sendable {
        public var slug: String
        public var short: String
        public var name: String
    }

    public struct Step: Codable, Hashable, Sendable, Identifiable {
        /// "Find the move."
        public struct Checkpoint: Codable, Hashable, Sendable {
            public var prompt: String
            public var hint: String
            public var correctText: String
            public var badge: String
            /// Other right moves, UCI.
            public var alsoAccept: [String]
        }

        public var ply: Int
        public var san: String
        public var uci: String
        /// After the move.
        public var fen: String
        public var narration: String?
        public var checkpoint: Checkpoint?
        public var id: Int { ply }
    }

    public struct LegendIndex: Codable, Hashable, Sendable {
        public var order: Int
        public var total: Int
    }

    public struct PlayItOut: Codable, Hashable, Sendable {
        public var positionSlug: String
        public var fromMove: Int
    }

    public var slug: String
    public var title: String
    public var idea: String
    public var legend: Legend
    public var event: String
    public var year: Int
    public var whiteName: String
    public var blackName: String
    public var legendColor: Side
    public var orient: Side
    public var startPly: Int
    public var endPly: Int
    public var startFen: String
    public var steps: [Step]
    public var intro: String
    public var story: String
    public var outro: String
    public var durationSec: Int
    public var contentVersion: Int
    public var legendIndex: LegendIndex
    public var playItOut: PlayItOut?
}

/// What the server knows about this member and a lesson.
public struct LessonRun: Codable, Hashable, Sendable {
    public var status: LessonState
    public var lastPly: Int?
    public var contentVersion: Int
    public var bestStars: Int
    public var lastStars: Int
    public var attempts: Int
    /// By ply.
    public var checkpoints: [String: CheckpointResult]
}

/// What happened in a lesson. `seq` counts from 1 inside one run; the server uses each number once, so a batch may be
/// sent again.
public enum LessonEvent: Codable, Hashable, Sendable {
    case start(seq: Int, resume: Bool, contentVersion: Int)
    case checkpoint(seq: Int, ply: Int, result: CheckpointResult)
    case position(seq: Int, ply: Int)
    case complete(seq: Int, hints: Int, shown: Int, firstTry: Int, durationMs: Int)

    private enum Keys: String, CodingKey { case type, seq, resume, contentVersion, ply, result, hints, shown, firstTry, durationMs }
    private enum Kind: String, Codable { case start, checkpoint, position, complete }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let seq = try c.decode(Int.self, forKey: .seq)
        switch try c.decode(Kind.self, forKey: .type) {
        case .start:
            self = .start(
                seq: seq, resume: try c.decode(Bool.self, forKey: .resume), contentVersion: try c.decode(Int.self, forKey: .contentVersion))
        case .checkpoint:
            self = .checkpoint(
                seq: seq, ply: try c.decode(Int.self, forKey: .ply), result: try c.decode(CheckpointResult.self, forKey: .result))
        case .position:
            self = .position(seq: seq, ply: try c.decode(Int.self, forKey: .ply))
        case .complete:
            self = .complete(
                seq: seq, hints: try c.decode(Int.self, forKey: .hints), shown: try c.decode(Int.self, forKey: .shown),
                firstTry: try c.decode(Int.self, forKey: .firstTry), durationMs: try c.decode(Int.self, forKey: .durationMs))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .start(let seq, let resume, let contentVersion):
            try c.encode(Kind.start, forKey: .type)
            try c.encode(seq, forKey: .seq)
            try c.encode(resume, forKey: .resume)
            try c.encode(contentVersion, forKey: .contentVersion)
        case .checkpoint(let seq, let ply, let result):
            try c.encode(Kind.checkpoint, forKey: .type)
            try c.encode(seq, forKey: .seq)
            try c.encode(ply, forKey: .ply)
            try c.encode(result, forKey: .result)
        case .position(let seq, let ply):
            try c.encode(Kind.position, forKey: .type)
            try c.encode(seq, forKey: .seq)
            try c.encode(ply, forKey: .ply)
        case .complete(let seq, let hints, let shown, let firstTry, let durationMs):
            try c.encode(Kind.complete, forKey: .type)
            try c.encode(seq, forKey: .seq)
            try c.encode(hints, forKey: .hints)
            try c.encode(shown, forKey: .shown)
            try c.encode(firstTry, forKey: .firstTry)
            try c.encode(durationMs, forKey: .durationMs)
        }
    }
}

/// The body of `POST /api/learn/lessons/{slug}/progress`.
public struct LessonProgressUpdate: Codable, Hashable, Sendable {
    /// One UUID per run of a lesson, lower case.
    public var runId: String
    public var events: [LessonEvent]
    /// Decides the "next" lesson of the answer.
    public var from: LessonSource?

    public init(runId: UUID, events: [LessonEvent], from: LessonSource? = nil) {
        self.runId = runId.uuidString.lowercased()
        self.events = events
        self.from = from
    }
}

public struct LessonSaved: Codable, Hashable, Sendable {
    public struct Next: Codable, Hashable, Sendable {
        public var slug: String
        public var title: String
        public var legendShort: String
    }

    public var status: LessonState
    public var lastPly: Int?
    public var stars: Int?
    public var bestStars: Int
    public var attempts: Int
    /// "first_lesson", once.
    public var milestone: String?
    public var next: Next?
    /// Bit i = step i of today's plan is done.
    public var planDone: Int
}

/// The body of `POST /api/learn/openings/{slug}/drill`.
public struct DrillResult: Codable, Hashable, Sendable {
    /// Lower case; the same id twice counts once.
    public var clientAttemptId: String
    public var mistakes: Int
    public var hintsUsed: Int
    public var timeMs: Int
    public var reviewedAt: Date

    public init(clientAttemptId: UUID = UUID(), mistakes: Int, hintsUsed: Int, timeMs: Int, reviewedAt: Date) {
        self.clientAttemptId = clientAttemptId.uuidString.lowercased()
        self.mistakes = mistakes
        self.hintsUsed = hintsUsed
        self.timeMs = timeMs
        self.reviewedAt = reviewedAt
    }
}

public struct DrillSaved: Codable, Hashable, Sendable {
    public struct Card: Codable, Hashable, Sendable {
        public var ref: String
        public var due: Date
        public var dueLabel: String
        public var created: Bool
        public var rescheduled: Bool
    }
    public var card: Card
}

extension APIRequest where Value == LessonProgress {
    public static func lessonProgress() -> Self {
        Self(.get, "/api/learn/progress", query: [("scope", "all")], access: .member, cache: .maxAge(.seconds(300)), keepsCopy: true)
    }

    public static func lessonProgress(legend slug: String) -> Self {
        Self(.get, "/api/learn/progress", query: [("legend", slug)], access: .member, cache: .maxAge(.seconds(300)), keepsCopy: true)
    }
}

extension APIRequest where Value == LessonDetail {
    public static func lesson(_ slug: String) -> Self {
        Self(.get, "/api/learn/lessons/\(slug.pathSegment)", access: .member, keepsCopy: true)
    }
}

extension APIRequest where Value == LessonSaved {
    public static func saveLesson(_ slug: String, _ update: LessonProgressUpdate) -> Self {
        Self(
            .post, "/api/learn/lessons/\(slug.pathSegment)/progress", body: update, access: .member, cache: .none,
            invalidates: ["/api/learn/progress", "/api/learn/lessons/\(slug.pathSegment)", "/api/train/today", "/api/home"])
    }
}

extension APIRequest where Value == DrillSaved {
    public static func saveDrill(_ slug: String, _ result: DrillResult) -> Self {
        Self(
            .post, "/api/learn/openings/\(slug.pathSegment)/drill", body: result, access: .member, cache: .none,
            invalidates: ["/api/train/today", "/api/me/badges"])
    }
}
