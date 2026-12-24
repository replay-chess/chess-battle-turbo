import Foundation
import Observation

/// One graded training answer waiting to be sent. The body is the wire form of `docs/native/analysis/07` §9.1.
public struct OutboxEntry: Codable, Hashable, Sendable, Identifiable {
    /// `clientAttemptId`, lower case. Writing the same id again replaces the entry.
    public var id: String
    public var reviewedAt: Date
    public var attempt: JSONValue

    public init(id: String, reviewedAt: Date, attempt: JSONValue) {
        self.id = id
        self.reviewedAt = reviewedAt
        self.attempt = attempt
    }
}

/// What the server said about one sent batch.
public struct OutboxReceipt: Hashable, Sendable {
    /// The answer's `data`: `results`, `bankDue`, `capRemaining`, `planDone`, `rating`.
    public var data: JSONValue
    public init(data: JSONValue) { self.data = data }
}

/// The durable queue of training answers, one per person, kept on disk until the server has them.
@MainActor
public protocol OutboxProtocol: AnyObject, Observable, Sendable {
    var pendingCount: Int { get }
    /// Set when sending stopped for a reason the person must act on (402), nil again after a successful send.
    var blockedBy: APIError? { get }

    /// Returns after the entry is on disk, so the screen may advance.
    func enqueue(_ entry: OutboxEntry) async throws
    /// Sends everything now: session end, going to the background, coming online, launch.
    func flush() async
    /// Each answered batch, from now on.
    func receipts() -> AsyncStream<OutboxReceipt>
}
