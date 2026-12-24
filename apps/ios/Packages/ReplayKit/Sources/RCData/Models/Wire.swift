import Foundation
import RCChess

// Small types that many answers share.

/// One value per side: `{ "w": …, "b": … }`.
public struct BySide<Value: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
    public var w: Value
    public var b: Value

    public init(w: Value, b: Value) {
        self.w = w
        self.b = b
    }

    public subscript(_ side: Side) -> Value {
        get { side == .white ? w : b }
        set { if side == .white { w = newValue } else { b = newValue } }
    }
}

/// Two squares, sent as `["e2", "e4"]`: a last move or an arrow.
public struct MoveSquares: Codable, Hashable, Sendable {
    public var from: String
    public var to: String

    public init(from: String, to: String) {
        self.from = from
        self.to = to
    }

    public init(from decoder: any Decoder) throws {
        var c = try decoder.unkeyedContainer()
        from = try c.decode(String.self)
        to = try c.decode(String.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(from)
        try c.encode(to)
    }
}

/// A result from the person's point of view.
public enum GameOutcome: String, UnknownDecodable {
    case win, loss, draw, unknown
}

/// The speed of a game, or a rating pool. Every list of the API is a part of this one.
public enum TimeClass: String, UnknownDecodable, CaseIterable {
    case bullet, blitz, rapid, classical, daily, untimed, unknown
}

/// Where a game was played.
public enum GameSource: String, UnknownDecodable, CaseIterable {
    case replay, chesscom, lichess, unknown
}

public enum AnalysisStatus: String, UnknownDecodable {
    case none, queued, running, done, failed, skipped, unknown

    /// The engine is at work, or waits for its turn.
    public var isOpen: Bool { self == .queued || self == .running }
}

public struct OpeningName: Codable, Hashable, Sendable {
    public var eco: String
    public var name: String
}

/// `{ "key": …, "label": … }`: a training theme or another labelled choice.
public struct KeyLabel: Codable, Hashable, Sendable {
    public var key: String
    public var label: String

    public init(key: String, label: String) {
        self.key = key
        self.label = label
    }
}

/// A clock setting in seconds.
public struct ClockSeconds: Codable, Hashable, Sendable {
    public var initialSeconds: Int
    public var incrementSeconds: Int

    public init(initialSeconds: Int, incrementSeconds: Int) {
        self.initialSeconds = initialSeconds
        self.incrementSeconds = incrementSeconds
    }

    public init(_ tc: TimeControl) { self.init(initialSeconds: tc.minutes * 60, incrementSeconds: tc.increment) }
}

// MARK: - Lists

extension APIResponse {
    /// `meta.nextCursor`: pass it with the same filters for the next page. Nil at the end of the list.
    public var nextCursor: String? { meta?["nextCursor"]?.stringValue }
    /// `meta.total`, on the first page of some lists.
    public var total: Int? { meta?["total"]?.intValue }
}

typealias Query = [(name: String, value: String)]

extension Array where Element == (name: String, value: String) {
    /// Adds a pair when there is a value.
    func with(_ name: String, _ value: (some CustomStringConvertible)?) -> Self {
        guard let value else { return self }
        return self + [(name, value.description)]
    }
}

extension String {
    /// A new `Idempotency-Key`: one per action of the person, kept for that action's retries.
    public static func idempotencyKey() -> String { UUID().uuidString.lowercased() }

    /// The code of a shared review or position in an address: links and people also write it in capitals.
    var shareCode: String { lowercased().pathSegment }

    /// One path segment.
    var pathSegment: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? self
    }
}
