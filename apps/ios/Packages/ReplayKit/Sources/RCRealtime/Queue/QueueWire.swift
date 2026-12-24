import Foundation
import RCChess
import RCData

/// What the person searches for: the parameters of `/play/online`.
public struct QueueRequest: Hashable, Sendable {
    public var tc: TimeControl
    public var position: OnlinePosition
    public var color: ColorChoice

    public init(tc: TimeControl, position: OnlinePosition = .legend, color: ColorChoice = .random) {
        self.tc = tc
        self.position = position
        self.color = color
    }

    func payload(since: Milliseconds?) -> JSONValue {
        let wire = switch color {
        case .white: "w"
        case .black: "b"
        case .random: "random"
        }
        var fields: [String: JSONValue] = [
            "tc": .string(tc.rawValue), "position": .string(position.rawValue), "color": .string(wire),
        ]
        fields["since"] = since.map { .int(Int64($0)) }
        return .object(fields)
    }
}

/// The ratings the matchmaker accepts.
public struct QueueRange: Codable, Hashable, Sendable {
    public var min: Int
    public var max: Int
    public var plusMinus: Int

    public init(min: Int, max: Int, plusMinus: Int) {
        self.min = min
        self.max = max
        self.plusMinus = plusMinus
    }
}

/// The answer of `queue:join`. Times are the server's.
public struct QueueTicket: Codable, Hashable, Sendable {
    public struct Rating: Codable, Hashable, Sendable {
        public var value: Int
        public var provisional: Bool
    }

    public var pool: RatingPool
    public var preset: TimeControl
    /// When the search began. A resumed search keeps it.
    public var joinedAt: Milliseconds
    public var serverNow: Milliseconds
    public var rating: Rating
    public var range: QueueRange
    public var widenAt: Milliseconds
    public var mergeAt: Milliseconds?
    public var timeoutAt: Milliseconds
    /// 0 or 30.
    public var studySeconds: Int
    /// The position both will play. Nil: the standard start.
    public var preview: Challenge.Position?
}

public struct QueueMatch: Codable, Hashable, Sendable {
    public struct Opponent: Codable, Hashable, Sendable {
        public var ref: String
        public var displayName: String
        public var initials: String
        public var avatarUrl: String?
        public var rating: Int
        public var provisional: Bool
    }

    public var gameRef: String
    public var you: Side
    public var opponent: Opponent
    public var preset: TimeControl
    /// The opponent looked for another time control of the same pool.
    public var merged: Bool
    public var rated: Bool
    /// The two played too many rated games today, so this one is casual.
    public var pairCap: Bool?
    public var startsAt: Milliseconds
    public var serverNow: Milliseconds
}
