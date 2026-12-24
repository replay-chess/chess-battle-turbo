import Foundation
import RCChess
import RCData

/// The events of a game room (packages/contracts/src/socket/events.ts), typed.
public enum GameEvent: Hashable, Sendable {
    public struct Phase: Codable, Hashable, Sendable {
        public var phase: GamePhase
        public var study: StudyInfo?
        public var firstMove: FirstMoveInfo?
        public var clocks: Clocks
    }
    public struct MoveApplied: Codable, Hashable, Sendable {
        public var seq: Int
        /// The number of this move, counted from the start of chess (the first move of a game is `startPly` + 1).
        public var ply: Int
        public var uci: String
        public var san: String
        public var by: Side
        public var clocks: Clocks
        public var check: Bool?
        public var premove: Bool?
        public var drawOfferCleared: Bool?
    }
    public struct Presence: Codable, Hashable, Sendable {
        public var side: Side
        public var online: Bool
        public var graceEndsAt: Milliseconds?
    }
    public struct Ended: Hashable, Sendable {
        public var result: GameResult
        public var clocks: Clocks
    }

    case snapshot(GameState)
    case phase(seq: Int, Phase)
    case studyReady(seq: Int, side: Side)
    case moveApplied(MoveApplied)
    case clockSync(seq: Int, clocks: Clocks, frozen: FrozenInfo?)
    case presence(seq: Int, Presence)
    case drawOffered(seq: Int, by: Side)
    case drawDeclined(seq: Int, by: Side, canOfferAtPly: Int)
    case drawCancelled(seq: Int)
    case ended(seq: Int, Ended)
    case result(seq: Int, GameResultReport)
    case rematchOffered(seq: Int, by: Side, expiresAt: Milliseconds)
    case rematchDeclined(seq: Int, by: Side)
    case rematchCancelled(seq: Int)
    case rematchExpired(seq: Int, reason: String)
    case rematchStarted(seq: Int, newRef: String)
    case spectators(Int)
    case failed
    case restarting(at: Milliseconds)

    /// The names a game screen listens to.
    public static let names: Set<String> = [
        "game:snapshot", "game:phase", "study:ready", "move:applied", "clock:sync", "presence:update", "draw:offered",
        "draw:declined", "draw:cancelled", "game:ended", "game:result", "rematch:offered", "rematch:declined",
        "rematch:cancelled", "rematch:expired", "rematch:started", "spectators:update", "game:error", "server:restarting",
    ]

    /// The place in the game's own order. Nil for events that stand outside it.
    public var seq: Int? {
        switch self {
        case .snapshot, .spectators, .failed, .restarting: nil
        case .moveApplied(let m): m.seq
        case .phase(let s, _), .studyReady(let s, _), .clockSync(let s, _, _), .presence(let s, _), .drawOffered(let s, _),
            .drawDeclined(let s, _, _), .drawCancelled(let s), .ended(let s, _), .result(let s, _), .rematchOffered(let s, _, _),
            .rematchDeclined(let s, _), .rematchCancelled(let s), .rematchExpired(let s, _), .rematchStarted(let s, _):
            s
        }
    }

    private struct Fields: Decodable {
        var seq: Int
        var side: Side?
        var by: Side?
        var clocks: Clocks?
        var frozen: FrozenInfo?
        var canOfferAtPly: Int?
        var expiresAt: Milliseconds?
        var reason: String?
        var newRef: String?
    }

    /// Reads an event of a game room. Nil when it is not one, or has a shape this build cannot read (the next event then
    /// shows a gap in `seq`, and the game asks for a snapshot).
    public init?(name: String, payload: JSONValue) {
        func read<T: Decodable>(_ type: T.Type) -> T? { try? payload.decode(type) }
        switch name {
        case "spectators:update":
            guard let n = payload["count"]?.intValue else { return nil }
            self = .spectators(n)
            return
        case "server:restarting":
            guard let at = payload["restartAt"]?.intValue else { return nil }
            self = .restarting(at: at)
            return
        case "game:error":
            self = .failed
            return
        case "game:snapshot":
            guard let s = read(GameState.self) else { return nil }
            self = .snapshot(s)
            return
        case "move:applied":
            guard let m = read(MoveApplied.self) else { return nil }
            self = .moveApplied(m)
            return
        default: break
        }
        guard let f = read(Fields.self) else { return nil }
        let seq = f.seq
        switch name {
        case "game:phase":
            guard let p = read(Phase.self) else { return nil }
            self = .phase(seq: seq, p)
        case "study:ready":
            guard let side = f.side else { return nil }
            self = .studyReady(seq: seq, side: side)
        case "clock:sync":
            guard let clocks = f.clocks else { return nil }
            self = .clockSync(seq: seq, clocks: clocks, frozen: f.frozen)
        case "presence:update":
            guard let p = read(Presence.self) else { return nil }
            self = .presence(seq: seq, p)
        case "draw:offered":
            guard let by = f.by else { return nil }
            self = .drawOffered(seq: seq, by: by)
        case "draw:declined":
            guard let by = f.by, let ply = f.canOfferAtPly else { return nil }
            self = .drawDeclined(seq: seq, by: by, canOfferAtPly: ply)
        case "draw:cancelled":
            self = .drawCancelled(seq: seq)
        case "game:ended":
            guard let result = read(GameResult.self), let clocks = f.clocks else { return nil }
            self = .ended(seq: seq, Ended(result: result, clocks: clocks))
        case "game:result":
            guard let r = read(GameResultReport.self) else { return nil }
            self = .result(seq: seq, r)
        case "rematch:offered":
            guard let by = f.by else { return nil }
            self = .rematchOffered(seq: seq, by: by, expiresAt: f.expiresAt ?? 0)
        case "rematch:declined":
            guard let by = f.by else { return nil }
            self = .rematchDeclined(seq: seq, by: by)
        case "rematch:cancelled":
            self = .rematchCancelled(seq: seq)
        case "rematch:expired":
            self = .rematchExpired(seq: seq, reason: f.reason ?? "timeout")
        case "rematch:started":
            guard let ref = f.newRef else { return nil }
            self = .rematchStarted(seq: seq, newRef: ref)
        default:
            return nil
        }
    }
}

/// One player's rating change in the game's pool.
public struct RatingChange: Codable, Hashable, Sendable {
    /// "bullet", "blitz", "rapid"
    public var pool: String
    public var before: Int
    public var after: Int
    public var delta: Int
    public var provisional: Bool

    public init(pool: String, before: Int, after: Int, delta: Int, provisional: Bool) {
        self.pool = pool
        self.before = before
        self.after = after
        self.delta = delta
        self.provisional = provisional
    }
}

/// `game:result`: what the finished game changed. It comes a moment after `game:ended`.
public struct GameResultReport: Codable, Hashable, Sendable {
    public struct ArenaSide: Codable, Hashable, Sendable {
        public var points: Int
        public var fire: Bool
        public var rank: Int?
    }
    public struct Arena: Codable, Hashable, Sendable {
        public var sides: BySide<ArenaSide>
        public var of: Int
        public var endsAt: Milliseconds
        public var arenaClosed: Bool
    }
    public struct Review: Codable, Hashable, Sendable {
        public enum Status: String, UnknownDecodable { case queued, skipped, unknown }
        public var status: Status
        public var etaSec: Double?
    }

    /// Both changes of a rated game, nil for a casual one.
    public var ratings: BySide<RatingChange>?
    public var tournament: Arena?
    public var review: Review?

    public init(ratings: BySide<RatingChange>? = nil, tournament: Arena? = nil, review: Review? = nil) {
        self.ratings = ratings
        self.tournament = tournament
        self.review = review
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ratings = c.optional(.ratings)
        tournament = c.optional(.tournament)
        review = c.optional(.review)
    }
}
