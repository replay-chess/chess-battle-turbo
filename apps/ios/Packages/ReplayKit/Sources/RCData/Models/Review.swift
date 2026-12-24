import Foundation
import RCChess

// Game Review: `packages/contracts/src/http/review.ts`, docs/native/analysis/08 §2.

/// The grade of a move, as the review texts name it.
public enum MoveJudgement: String, UnknownDecodable, CaseIterable {
    case brilliant, great, best, excellent, good, book, forced, interesting, inaccuracy, mistake, miss, blunder, unknown
}

/// The five plans a member can pick in a key moment.
public enum PlanIntent: String, UnknownDecodable, CaseIterable {
    case attack, defend, trade, improve, unsure, unknown

    public static let allCases: [PlanIntent] = [.attack, .defend, .trade, .improve, .unsure]
}

/// `v` false = the checker could not prove the sentence.
public struct ReviewSentence: Codable, Hashable, Sendable {
    public var t: String
    public var v: Bool
}

public enum MomentResult: String, UnknownDecodable {
    case found, revealed, unknown
    case foundRetry = "found_retry"
}

/// A key moment: a position the member should think about again.
public struct ReviewMoment: Codable, Hashable, Sendable, Identifiable {
    public struct Card: Codable, Hashable, Sendable {
        public var ref: String
        public var dueLabel: String
    }

    public var ply: Int
    public var moveLabel: String
    public var judgement: MoveJudgement
    public var playedUci: String
    public var playedSan: String
    public var bestUci: String
    public var bestSan: String
    /// Other moves that count as right, UCI.
    public var accept: [String]
    public var line: String
    public var lineSan: String
    public var winBefore: Double
    public var winAfter: Double
    public var intent: PlanIntent
    public var ask: String
    public var why: [ReviewSentence]
    /// Answers per plan, keyed by `PlanIntent.rawValue`.
    public var plan: [String: String]
    public var inBank: Bool
    public var card: Card?
    public var result: MomentResult?
    public var attempts: Int

    public var id: Int { ply }
    public func planText(_ intent: PlanIntent) -> String? { plan[intent.rawValue] }
}

/// `GET /api/review/{ref}`: the game, the grades and the coach's review.
public struct GameReview: Codable, Hashable, Sendable {
    public struct Game: Codable, Hashable, Sendable {
        public enum Mode: String, UnknownDecodable {
            case online, friend, bot, tournament, imported, unknown
            case legendBot = "legend_bot"
        }

        public struct Clock: Codable, Hashable, Sendable {
            public var label: String
            public var timeClass: TimeClass?
            public var initialSec: Int
            public var incSec: Int
        }

        public struct Legend: Codable, Hashable, Sendable {
            public var name: String
            public var compareHref: String
        }

        public var mode: Mode
        public var source: GameSource
        public var startFen: String
        public var startPly: Int
        public var tc: Clock
        /// "1-0", "0-1", "1/2-1/2", "*"
        public var result: String
        public var endLabel: String
        public var playedAt: Date
        public var playedAtLabel: String
        public var opening: OpeningName?
        public var legend: Legend?
    }

    public struct Player: Codable, Hashable, Sendable {
        public var name: String
        public var rating: Int?
        public var initials: String
        public var kind: GameRow.Opponent.Kind
        public var isYou: Bool
        public var provisional: Bool?
    }

    public struct Failure: Codable, Hashable, Sendable {
        public var failedAtPly: Int
        public var retryable: Bool
        public var retryAt: Date?
        public var code: AnalysisFailure
    }

    public struct Queue: Codable, Hashable, Sendable {
        public var position: Int
        public var etaSec: Int
    }

    /// The engine's part. The packed strings and numbers are described in docs/native/analysis/08 §3.
    public struct Analysis: Codable, Hashable, Sendable {
        public struct Phases: Codable, Hashable, Sendable {
            public var middlegamePly: Int?
            public var endgamePly: Int?
        }

        public var version: Int
        public var engineLabel: String
        public var depthLabel: String
        public var gradedPlies: Int
        public var totalPlies: Int
        public var evals: [Int]
        /// Best moves, UCI, one per ply, separated by spaces.
        public var best: String
        /// One letter per ply.
        public var j: String
        public var accuracy: BySide<Int?>
        /// Opening, middlegame, endgame; -1 = no moves in that part.
        public var phaseAccuracy: BySide<[Double]>
        public var phases: Phases
        public var counts: BySide<[Int]>
        public var failure: Failure?
        public var queue: Queue?
    }

    public struct Content: Codable, Hashable, Sendable {
        public enum TextStatus: String, UnknownDecodable { case pending, template, ready, fallback, composed, unknown }

        public struct Progress: Codable, Hashable, Sendable {
            public var momentIndex: Int
            public var startedAt: Date?
            public var completedAt: Date?
        }

        public var textStatus: TextStatus
        public var textJobQueued: Bool?
        public var summary: [ReviewSentence]
        public var coachLine: ReviewSentence?
        public var phaseLine: String
        public var headline: String?
        public var isClean: Bool
        public var bestPly: Int?
        public var bestDecision: String?
        public var moments: [ReviewMoment]
        public var progress: Progress
    }

    public struct Share: Codable, Hashable, Sendable {
        public var code: String
        public var url: String
        public var imageUrl: String?
        public var expiresAt: Date
        public var showUsername: Bool
    }

    public var v: Int
    public var ref: String
    public var status: AnalysisStatus
    public var game: Game
    public var players: BySide<Player>
    public var you: Side
    /// UCI, separated by spaces.
    public var moves: String
    public var san: String
    public var clocks: [Int]
    public var analysis: Analysis?
    public var review: Content?
    public var share: Share?
}

public enum AnalysisFailure: String, UnknownDecodable {
    case timeout, `internal`, unknown
    case engineFailed = "engine_failed"
    case workerStalled = "worker_stalled"
}

/// `GET /api/review/{ref}/status`: how far the analysis is.
public struct ReviewStatus: Codable, Hashable, Sendable {
    public struct Analysis: Codable, Hashable, Sendable {
        public var status: AnalysisStatus
        public var gradedPlies: Int
        public var totalPlies: Int
        public var failedAtPly: Int?
        public var retryable: Bool
        public var retryAt: Date?
        public var code: AnalysisFailure?
        public var etaSec: Int?
    }

    public struct Review: Codable, Hashable, Sendable {
        public var ready: Bool
        public var accuracy: Int?
        public var momentsCount: Int
        public var isClean: Bool
        public var coachLine: String?
        public var coachLineVerified: Bool?
    }

    public struct Bank: Codable, Hashable, Sendable {
        public var count: Int
        public var plies: [Int]
    }

    public var v: Int
    public var analysis: Analysis
    public var review: Review
    public var comparison: LegendSummary?
    public var bank: Bank?
}

public struct AnalysisQueued: Codable, Hashable, Sendable {
    public var status: AnalysisStatus
    public var position: Int
    public var etaSec: Int
}

public struct AnalysisRetried: Codable, Hashable, Sendable {
    public var status: AnalysisStatus
    public var resumeFromPly: Int
    public var etaSec: Int
}

/// What the member did in the key moments, for `PATCH /api/review/{ref}/progress`.
public struct ReviewProgressEvent: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Hashable, Sendable {
        case viewed, attempt, revealed
        case planPicked = "plan_picked"
        case showLine = "show_line"
    }

    public var type: Kind
    public var ply: Int
    public var at: Date
    /// `attempt`
    public var uci: String?
    public var correct: Bool?
    /// `plan_picked`
    public var chip: PlanIntent?

    public init(_ type: Kind, ply: Int, at: Date, uci: String? = nil, correct: Bool? = nil, chip: PlanIntent? = nil) {
        self.type = type
        self.ply = ply
        self.at = at
        self.uci = uci
        self.correct = correct
        self.chip = chip
    }
}

public struct ReviewProgressUpdate: Codable, Hashable, Sendable {
    public var momentIndex: Int
    public var events: [ReviewProgressEvent]

    public init(momentIndex: Int, events: [ReviewProgressEvent]) {
        self.momentIndex = momentIndex
        self.events = events
    }
}

public struct MomentBanked: Codable, Hashable, Sendable {
    public struct Card: Codable, Hashable, Sendable {
        public var ref: String
        public var dueAt: Date
        public var dueLabel: String
    }
    public var ply: Int
    public var inBank: Bool
    public var card: Card?
}

/// The answer of `POST /api/review/{ref}/complete`.
public struct ReviewCompleted: Codable, Hashable, Sendable {
    public var accuracy: Int?
    public var moments: Int
    public var found: Int
    public var revealed: Int
    public var isClean: Bool
    public var bestThisMonth: Bool
    public var completedAt: Date
}

/// `GET /api/review/{ref}/complete`: the page after a review.
public struct ReviewCompletePage: Codable, Hashable, Sendable {
    public struct Header: Codable, Hashable, Sendable {
        public var eyebrow: String
        public var opponentName: String
        public var resultLabel: String
    }

    public struct Moment: Codable, Hashable, Sendable, Identifiable {
        public var ply: Int
        public var moveLabel: String
        public var fenAfter: String
        public var playedSan: String
        public var bestSan: String
        public var judgement: MoveJudgement
        public var why0: String?
        public var result: MomentResult?
        public var inBank: Bool?
        public var id: Int { ply }
    }

    /// A move worth remembering.
    public struct Standout: Codable, Hashable, Sendable, Identifiable {
        public var ply: Int
        public var moveLabel: String
        public var fenAfter: String
        public var san: String
        public var judgement: MoveJudgement
        public var caption: String
        public var id: Int { ply }
    }

    public var v: Int
    public var ref: String
    public var header: Header
    public var accuracy: Int?
    public var moments: [Moment]
    public var found: Int
    public var reviewed: Int
    public var isClean: Bool
    public var bestDecision: String?
    public var brilliant: Int
    public var standouts: [Standout]
    public var bestThisMonth: Bool
    public var partial: Bool
    public var shareEnabled: Bool
    /// Missing when training is off.
    public var added: Int?
    public var nextDueAt: Date?
    public var nextDueLabel: String?
    public var drillHref: String?
}

// MARK: - Your game beside the legend's

/// `GET /api/review/{ref}/legend`
public struct LegendCompare: Codable, Hashable, Sendable {
    public struct Legend: Codable, Hashable, Sendable {
        public var name: String
        public var fullName: String
        public var year: Int?
        public var title: String
        public var positionRef: String
    }

    public struct Divergence: Codable, Hashable, Sendable {
        public var ply: Int
        public var moveLabel: String
        public var by: DivergedBy
        public var userUci: String
        public var userSan: String
        public var legendUci: String
        public var legendSan: String
        public var fenBefore: String
    }

    /// Chances to win, 0 to 100.
    public struct Evaluation: Codable, Hashable, Sendable {
        public var userWin: Double
        public var legendWin: Double
    }

    public struct Line: Codable, Hashable, Sendable {
        public struct Row: Codable, Hashable, Sendable {
            public var n: String
            public var w: String?
            public var b: String?
            public var mark: LineMark
        }
        /// UCI, separated by spaces.
        public var uci: String
        public var rows: [Row]
    }

    public struct Practice: Codable, Hashable, Sendable {
        public var ply: Int
        public var href: String
        public var botElo: Int
    }

    public var v: Int
    public var ref: String
    public var status: ComparisonStatus
    public var attempts: Int
    public var analysisStatus: AnalysisStatus
    public var legend: Legend
    public var you: Side
    public var players: BySide<GameReview.Player>
    public var startFen: String
    public var startPly: Int
    public var matched: Int
    public var compared: Int
    public var divergence: Divergence?
    public var evalAtDivergence: Evaluation?
    public var legendResult: LegendResult
    public var legendTotalMoves: Int?
    public var userResult: GameOutcome
    public var summaryLine: String
    public var paragraph: String
    public var outcomeLine: String
    public var yourLine: Line
    public var legendLine: Line
    public var practice: Practice
    public var hasExplanation: Bool
    /// Only when asked for.
    public var explanation: BoardExplanation?
    public var audioUrl: String?
    public var updatedAt: Date
}

/// A narrated explanation that moves the board. Times are seconds.
public struct BoardExplanation: Codable, Hashable, Sendable {
    public struct Visual: Codable, Hashable, Sendable {
        public enum Kind: String, UnknownDecodable {
            case highlight, arrow, showMove, clearVisuals, resetBoard, undoMoves, annotateSquare, annotate, showEvalBar, unknown
        }
        public var type: Kind
        public var squares: [String]?
        public var color: String?
        public var from: String?
        public var to: String?
        public var san: String?
        public var count: Double?
        public var square: String?
        public var symbol: String?
        public var icon: String?
        public var score: Double?
        public var description: String?
        public var triggerTime: Double?
    }

    public struct Segment: Codable, Hashable, Sendable {
        @Lossy public var visuals: [Visual]
        public var narration: String
        public var startTime: Double
        public var endTime: Double
    }

    public struct Alignment: Codable, Hashable, Sendable {
        public var words: [String]
        public var startTimes: [Double]
        public var endTimes: [Double]
    }

    public var fen: String
    public var segments: [Segment]
    public var audioFile: String?
    public var alignment: Alignment?
    public var generatedAt: String?
}

public struct CompareStarted: Codable, Hashable, Sendable { public var status: String }

// MARK: - Practice

/// `GET /api/practice/context`: a game against the computer from one position.
public struct PracticeContext: Codable, Hashable, Sendable {
    public enum Source: String, UnknownDecodable { case game, position, fen, unknown }
    public var source: Source
    public var fen: String
    public var sideToMove: Side
    public var humanColor: Side
    public var title: String
    public var fromLabel: String?
    public var botElo: Int
    public var backHref: String
    public var compareHref: String?
    public var planLine: String?
}

// MARK: - Sharing

/// The member's own link to a review.
public struct ReviewShareLink: Codable, Hashable, Sendable {
    public var code: String
    public var url: String
    /// 1200 x 630 PNG.
    public var imageUrl: String
    public var expiresAt: Date
    public var showUsername: Bool
}

/// `GET /api/share/{code}`: a review somebody shared.
public struct SharedReview: Codable, Hashable, Sendable {
    public struct Player: Codable, Hashable, Sendable {
        public var name: String
        public var rating: Int?
        /// The person who shared it.
        public var isYou: Bool
        public var provisional: Bool?
    }

    public struct Accuracy: Codable, Hashable, Sendable {
        public var you: Double?
        public var opp: Double?
    }

    public struct Moment: Codable, Hashable, Sendable {
        public var ply: Int
        public var playedSan: String
        public var bestSan: String
        /// 1 to 12, the letters' order of docs/native/analysis/08 §3.2.
        public var judgement: Int
        public var caption: String
        public var arrow: MoveSquares
    }

    public struct Review: Codable, Hashable, Sendable {
        public var v: Int
        public var kind: String
        public var players: BySide<Player>
        public var result: String
        public var endLabel: String
        public var tcLabel: String
        public var playedOn: String
        public var startFen: String
        public var moves: String
        public var san: String
        public var j: String
        public var evals: [Int]
        public var accuracy: Accuracy
        public var moment: Moment?
        public var summary: [String]
        public var gradingVersion: Int
    }

    public var code: String
    public var url: String
    public var imageUrl: String
    public var expiresAt: Date?
    public var review: Review
}

// MARK: - Endpoints

private func reviewCaches(_ ref: String) -> [String] { ["/api/review/\(ref.pathSegment)", "/api/me/games", "/api/home"] }

extension APIRequest where Value == GameReview {
    public static func review(_ ref: String) -> Self { Self(.get, "/api/review/\(ref.pathSegment)", keepsCopy: true) }
}

extension APIRequest where Value == ReviewStatus {
    public static func reviewStatus(_ ref: String) -> Self { Self(.get, "/api/review/\(ref.pathSegment)/status") }
}

extension APIRequest where Value == AnalysisQueued {
    public enum AnalyseReason: String, Codable, Sendable { case opened, regrade }

    public static func analyse(_ ref: String, reason: AnalyseReason = .opened) -> Self {
        Self(.post, "/api/review/\(ref.pathSegment)/analyse", body: ["reason": reason], access: .member, cache: .none, invalidates: reviewCaches(ref))
    }
}

extension APIRequest where Value == AnalysisRetried {
    public static func retryAnalysis(_ ref: String) -> Self {
        Self(.post, "/api/review/\(ref.pathSegment)/retry", body: EmptyBody(), access: .member, cache: .none, invalidates: reviewCaches(ref))
    }
}

extension APIRequest where Value == NoContent {
    public static func saveReviewProgress(_ ref: String, _ update: ReviewProgressUpdate) -> Self {
        Self(
            .patch, "/api/review/\(ref.pathSegment)/progress", body: update, access: .member, cache: .none,
            invalidates: ["/api/review/\(ref.pathSegment)"])
    }

    /// Ends the link. The next one gets a new code.
    public static func revokeReviewShare(_ code: String) -> Self {
        Self(.delete, "/api/share/\(code.shareCode)", cache: .none, invalidates: ["/api/review/", "/api/share/\(code.shareCode)"])
    }
}

extension APIRequest where Value == MomentBanked {
    /// Puts a key moment into the Mistake Bank, or takes it out.
    public static func setMomentInBank(_ ref: String, ply: Int, _ inBank: Bool) -> Self {
        Self(
            .patch, "/api/review/\(ref.pathSegment)/moments/\(ply)", body: ["inBank": inBank], access: .member, cache: .none,
            invalidates: ["/api/review/\(ref.pathSegment)"] + trainCaches)
    }
}

extension APIRequest where Value == ReviewCompleted {
    public static func completeReview(_ ref: String) -> Self {
        Self(
            .post, "/api/review/\(ref.pathSegment)/complete", body: EmptyBody(), access: .member, cache: .none,
            invalidates: reviewCaches(ref) + trainCaches)
    }
}

extension APIRequest where Value == ReviewCompletePage {
    public static func reviewCompletePage(_ ref: String) -> Self {
        Self(.get, "/api/review/\(ref.pathSegment)/complete", keepsCopy: true)
    }
}

extension APIRequest where Value == Data {
    public static func reviewPGN(_ ref: String) -> Self { Self(.get, "/api/review/\(ref.pathSegment)/pgn", cache: .none) }
}

extension APIRequest where Value == LegendCompare {
    public static func legendCompare(_ ref: String, explanation: Bool = false) -> Self {
        Self(.get, "/api/review/\(ref.pathSegment)/legend", query: explanation ? [("include", "explanation")] : [], keepsCopy: true)
    }
}

extension APIRequest where Value == CompareStarted {
    public static func computeLegendCompare(_ ref: String) -> Self {
        Self(
            .post, "/api/review/\(ref.pathSegment)/legend/compute", body: EmptyBody(), access: .member, cache: .none,
            invalidates: ["/api/review/\(ref.pathSegment)"])
    }
}

extension PracticeStart {
    fileprivate var apiQuery: [(name: String, value: String)] {
        switch self {
        case .game(let ref, let ply): [("game", ref)].with("ply", ply)
        case .position(let ref): [("position", ref)]
        case .fen(let fen): [("fen", fen)]
        }
    }
}

extension APIRequest where Value == PracticeContext {
    public static func practice(_ start: PracticeStart) -> Self {
        Self(.get, "/api/practice/context", query: start.apiQuery, access: .member)
    }
}

extension APIRequest where Value == ReviewShareLink {
    /// Gives the same link again while one is live. `moment` is the ply for the picture.
    public static func shareReview(
        _ ref: String, showUsername: Bool = true, moment ply: Int? = nil, from source: ShareSource = .reviewMenu,
        key: String? = nil
    ) -> Self {
        Self(
            .post, "/api/review/\(ref.pathSegment)/share", body: ShareReviewBody(showUsername: showUsername, momentPly: ply, from: source),
            access: .member, idempotencyKey: key, cache: .none, invalidates: ["/api/review/\(ref.pathSegment)"])
    }

    public static func updateReviewShare(_ code: String, showUsername: Bool) -> Self {
        Self(
            .patch, "/api/share/\(code.shareCode)", body: ["showUsername": showUsername], cache: .none,
            invalidates: ["/api/review/", "/api/share/\(code.shareCode)"])
    }
}

extension APIRequest where Value == SharedReview {
    public static func sharedReview(_ code: String) -> Self {
        Self(.get, "/api/share/\(code.shareCode)", access: .open, cache: .maxAge(.seconds(300)))
    }
}

/// Where a review was shared from.
public enum ShareSource: String, Codable, Sendable {
    case complete
    case reviewMenu = "review_menu"
}

// MARK: - Bodies

private struct ShareReviewBody: Encodable {
    var showUsername: Bool
    var momentPly: Int?
    var from: ShareSource
}
