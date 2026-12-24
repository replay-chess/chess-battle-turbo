import Foundation
import Observation

/// The connection as the person sees it (docs/native/analysis/03 §4.1).
public enum RealtimeStatus: String, Hashable, Sendable {
    /// Nobody needs the socket.
    case idle
    case connecting
    case live
    case reconnecting
    /// The device has no network.
    case offline
    /// The token was refused.
    case unauthorized
    /// This build is too old for the server: stop and ask for an update.
    case upgradeRequired
}

/// Why the socket is open. It stays up while any hold exists.
public enum RealtimeHoldKind: String, Hashable, Sendable, CaseIterable {
    case user, game, queue, lobby, activation, review
    case arenaSearch = "arena_search"

    /// A critical hold keeps the socket while the app is in the background for a short time.
    public var isCritical: Bool { [.game, .queue, .activation, .arenaSearch].contains(self) }
}

/// Keeps the socket open until `release()` or until the last reference goes away.
public final class RealtimeHold: Sendable {
    public let kind: RealtimeHoldKind
    private let onRelease: @Sendable () -> Void

    /// `onRelease` may run more than once and from any thread.
    public init(kind: RealtimeHoldKind, onRelease: @escaping @Sendable () -> Void) {
        self.kind = kind
        self.onRelease = onRelease
    }

    public func release() { onRelease() }
    deinit { onRelease() }
}

/// One event from the server, as it arrived.
public struct RealtimeEvent: Hashable, Sendable {
    /// "game:move", "analysis:progress"
    public var name: String
    public var payload: JSONValue

    public init(name: String, payload: JSONValue) {
        self.name = name
        self.payload = payload
    }
}

/// A refused or unanswered command. `code` is the server's ack code, or one of the local ones.
public struct RealtimeError: Error, Hashable, Sendable {
    public var code: String
    public var message: String
    public var details: JSONValue?

    public init(code: String, message: String = "", details: JSONValue? = nil) {
        self.code = code
        self.message = message
        self.details = details
    }

    /// The command was not sent: the socket is not live.
    public static let notConnected = RealtimeError(code: "not_connected")
    /// No ack in time. The command may still have run on the server.
    public static let timedOut = RealtimeError(code: "timeout")
}

/// The one socket of the app. Views read `status` directly: implementations are `@Observable`.
///
/// This is the low level. Games, the queue and arenas have their own typed controllers in RCRealtime on top of it.
@MainActor
public protocol RealtimeProtocol: AnyObject, Observable, Sendable {
    var status: RealtimeStatus { get }

    /// Opens the socket when it is the first hold.
    func hold(_ kind: RealtimeHoldKind) -> RealtimeHold
    /// Every event whose name is in `names` (all events when empty), from now on. Any number of readers.
    func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent>
    /// Sends a command and waits for its ack's `data`. Throws `RealtimeError`.
    func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue
    /// Sends a command without waiting. Dropped when the socket is not live.
    func send(_ name: String, _ payload: JSONValue)
    /// Try again now: the person tapped Retry, or the app came to the front.
    func reconnect()
}

extension RealtimeProtocol {
    public func events(_ names: String...) -> AsyncStream<RealtimeEvent> { events(Set(names)) }
    public func request(_ name: String, _ payload: JSONValue) async throws -> JSONValue {
        try await request(name, payload, timeout: .seconds(8))
    }
}
