import Foundation
import RCChess
import RCData

/// Ends something: a handler, a room. `cancel()` may run more than once.
@MainActor
public final class RealtimeSubscription {
    private var onCancel: (@MainActor () -> Void)?
    public init(_ onCancel: @escaping @MainActor () -> Void) { self.onCancel = onCancel }

    public func cancel() {
        onCancel?()
        onCancel = nil
    }
}

/// How the token of a running connection does. While a game runs, a chip shows this; nothing covers the board.
public enum RealtimeAuthStatus: Hashable, Sendable {
    case ok
    /// The token was refused; the next try is at `retryAt` (device time).
    case refreshing(retryAt: Milliseconds, since: Milliseconds)
    /// Back again. It turns into `ok` after three seconds.
    case recovered
    /// Two minutes of tries did not help.
    case failed
}

/// What happens to the app around the connection.
public enum RealtimeLifecycleEvent: Hashable, Sendable {
    /// The app went to the background. The connection stays for as long as the system allows.
    case background
    /// The system stops the app now, or the time in the background is over.
    case suspending
    case foreground
    /// The person signs out: leave every room now.
    case signOut
}

extension RealtimeEvent {
    /// The first message of every connection: `{ bootId, useq, serverNow }`.
    public static let hello = "session:hello"
    /// Made on the device: events for this user were missed while the connection was down, so whatever they would have
    /// changed has to be fetched again (docs/native/analysis/03 §5.3).
    public static let resync = "session:resync"
}

/// The connection as the controllers of this module use it: handlers that run at once and in order, rooms that are joined
/// again after every reconnect, and whole answers. Features use `RealtimeProtocol` and the controllers.
@MainActor
public protocol RealtimeSocket: RealtimeProtocol {
    var auth: RealtimeAuthStatus { get }
    /// Shared by everything that shows a time of the server.
    var serverClock: SyncedServerClock { get }
    var time: any RealtimeTime { get }
    /// What the person looks at, so that an event is told once.
    var screens: OpenScreens { get }
    var arenas: ArenaStore { get }

    /// Runs `handler` for every event in `names`, in the order of arrival.
    func on(_ names: Set<String>, _ handler: @escaping @MainActor (RealtimeEvent) -> Void) -> RealtimeSubscription
    /// Runs `handler` after every change of `status`.
    func onStatus(_ handler: @escaping @MainActor (RealtimeStatus) -> Void) -> RealtimeSubscription
    func onLifecycle(_ handler: @escaping @MainActor (RealtimeLifecycleEvent) -> Void) -> RealtimeSubscription
    /// Runs `join` now, when live, and after every reconnect. Cancelling runs `leave`, when live.
    func room(join: @escaping @MainActor () -> Void, leave: @escaping @MainActor () -> Void) -> RealtimeSubscription
    /// Sends a command and returns the whole answer, positive or not. Throws `RealtimeError.notConnected` or `.timedOut`.
    func command(_ name: String, _ payload: JSONValue, timeout: Duration) async throws(RealtimeError) -> Ack
    /// Fetches a new token and hands it to the server. The rights of the user changed.
    @discardableResult func refreshToken() async -> Bool
}

extension RealtimeSocket {
    /// With the protocol's usual five seconds.
    public func command(_ name: String, _ payload: JSONValue) async throws(RealtimeError) -> Ack {
        try await command(name, payload, timeout: .seconds(5))
    }

    /// `clock:ping`: one sample for the server clock.
    func pingClock() {
        let sentAt = time.nowMs
        Task {
            guard case .ok(let body)? = try? await command("clock:ping", ["c": .int(Int64(sentAt))]),
                let server = body["s"]?.intValue
            else { return }
            serverClock.sample(sentAt: sentAt, server: server, receivedAt: time.nowMs)
        }
    }
}

/// Which things of the realtime server this device shows now. An event about one of them belongs to its screen; about
/// anything else the app shows a message (`UserEvents`).
@MainActor
public final class OpenScreens {
    weak var queue: QueueController?
    private var counts: [String: Int] = [:]

    init() {}

    /// The queue screen handles a match itself, unless the search moved to another device.
    var isSearching: Bool { queue.map { $0.model.failure?.kind != .moved } ?? false }

    func opened(_ kind: Kind, _ id: String) -> RealtimeSubscription {
        let key = "\(kind):\(id)"
        counts[key, default: 0] += 1
        return RealtimeSubscription { [weak self] in
            guard let self, let n = counts[key] else { return }
            counts[key] = n > 1 ? n - 1 : nil
        }
    }

    func shows(_ kind: Kind, _ id: String) -> Bool { counts["\(kind):\(id)"] != nil }

    enum Kind { case game, arena, challenge }
}

/// What controllers get from an app without a connection (previews): nothing happens.
@MainActor @Observable
final class InertSocket: RealtimeSocket {
    static let shared = InertSocket()
    var status: RealtimeStatus { .idle }
    var auth: RealtimeAuthStatus { .ok }
    let serverClock: SyncedServerClock
    let time: any RealtimeTime = SystemTime.shared
    let screens = OpenScreens()
    @ObservationIgnored private(set) lazy var arenas = ArenaStore(socket: self)

    private init() { serverClock = SyncedServerClock(time: SystemTime.shared) }

    func hold(_ kind: RealtimeHoldKind) -> RealtimeHold { RealtimeHold(kind: kind, onRelease: {}) }
    func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent> { AsyncStream { $0.finish() } }
    func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue { throw RealtimeError.notConnected }
    func send(_ name: String, _ payload: JSONValue) {}
    func reconnect() {}
    func on(_ names: Set<String>, _ handler: @escaping @MainActor (RealtimeEvent) -> Void) -> RealtimeSubscription { .init {} }
    func onStatus(_ handler: @escaping @MainActor (RealtimeStatus) -> Void) -> RealtimeSubscription { .init {} }
    func onLifecycle(_ handler: @escaping @MainActor (RealtimeLifecycleEvent) -> Void) -> RealtimeSubscription { .init {} }
    func room(join: @escaping @MainActor () -> Void, leave: @escaping @MainActor () -> Void) -> RealtimeSubscription { .init {} }
    func command(_ name: String, _ payload: JSONValue, timeout: Duration) async throws(RealtimeError) -> Ack { throw .notConnected }
    func refreshToken() async -> Bool { false }
}

extension RealtimeProtocol {
    /// The connection behind the protocol. Views hold `any RealtimeProtocol`; the controllers of this module need more.
    var socket: any RealtimeSocket { self as? any RealtimeSocket ?? InertSocket.shared }

    /// The person's searches and games in arenas. One for the whole app: a search goes on while its screen is closed.
    public var arenas: ArenaStore { socket.arenas }
}
