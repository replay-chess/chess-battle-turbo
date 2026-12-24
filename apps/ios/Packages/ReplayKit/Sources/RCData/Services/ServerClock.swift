import Foundation

/// The server's time on this device (docs/native/analysis/03 §10.1). Game clocks and countdowns use it, never `Date()`.
public protocol ServerClock: Sendable {
    /// Milliseconds since 1970 on the server's clock. It never jumps when the person changes the device's time.
    var nowMs: Double { get }
}

extension ServerClock {
    public var now: Date { Date(timeIntervalSince1970: nowMs / 1000) }
}

/// The device's own time, for before the first server answer.
public struct DeviceClock: ServerClock {
    public init() {}
    public var nowMs: Double { Date().timeIntervalSince1970 * 1000 }
}

/// A clock that stands still: fixtures, snapshots and tests.
public struct FrozenClock: ServerClock {
    public let nowMs: Double

    public init(_ date: Date) { nowMs = date.timeIntervalSince1970 * 1000 }
    public init(nowMs: Double) { self.nowMs = nowMs }

    /// Thursday 24 December 2026, 18:30 UTC: "today" of every recorded answer.
    public static let fixtures = FrozenClock(nowMs: 1_798_137_000_000)
}
