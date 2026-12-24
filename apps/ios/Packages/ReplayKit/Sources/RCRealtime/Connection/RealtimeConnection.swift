import Foundation
import Observation
import RCChess
import RCData

/// The one connection to the realtime server (docs/native/analysis/03 §2.3, §4, §5.3, §20). It is open while somebody
/// holds it. It reconnects by itself, joins the rooms again, renews the token and notices missed events.
@MainActor @Observable
public final class RealtimeConnection: RealtimeSocket {
    public private(set) var status: RealtimeStatus = .idle
    public private(set) var auth: RealtimeAuthStatus = .ok

    @ObservationIgnored public let serverClock: SyncedServerClock
    @ObservationIgnored public let time: any RealtimeTime
    @ObservationIgnored public let screens = OpenScreens()
    @ObservationIgnored public private(set) lazy var arenas = ArenaStore(socket: self)

    @ObservationIgnored private let url: URL
    @ObservationIgnored private let build: String
    @ObservationIgnored private let tokens: any SocketTokenSource
    @ObservationIgnored private let transport: any SocketTransport
    @ObservationIgnored private let random: () -> Double

    @ObservationIgnored private var holds: [RealtimeHoldKind: Int] = [:]
    @ObservationIgnored private let events = HandlerList<(names: Set<String>, run: (RealtimeEvent) -> Void)>()
    @ObservationIgnored private let statusHandlers = HandlerList<(RealtimeStatus) -> Void>()
    @ObservationIgnored private let lifecycleHandlers = HandlerList<(RealtimeLifecycleEvent) -> Void>()
    @ObservationIgnored private let rooms = HandlerList<() -> Void>()

    @ObservationIgnored private var session: SocketSession?
    /// Rises with every try, so that a slow token answer cannot open a second socket.
    @ObservationIgnored private var attempt = 0
    @ObservationIgnored private var isConnecting = false
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var token: SocketToken?
    @ObservationIgnored private var retryTimer: RealtimeTimer?
    @ObservationIgnored private var authTimer: RealtimeTimer?
    @ObservationIgnored private var refreshTimer: RealtimeTimer?
    /// Nil while there is no accepted connection.
    @ObservationIgnored private var liveSince: Milliseconds?

    @ObservationIgnored private var hello: (bootId: String, useq: Int)?
    @ObservationIgnored private var lastUseq = 0

    @ObservationIgnored private var path = NetworkPath(isOnline: true)
    @ObservationIgnored private var sessionInterface: String?
    @ObservationIgnored private var isParked = false
    @ObservationIgnored private var isSignedOut = false
    /// Rises with every sign-out: a token that was asked for before belongs to somebody else.
    @ObservationIgnored private var signOuts = 0

    enum Timing {
        static let refreshBefore: Milliseconds = 120_000
        static let refreshSoonest: Milliseconds = 5_000
        static let authRetryEvery: Milliseconds = 3_000
        static let authRetryFor: Milliseconds = 120_000
        static let recoveredShown: Milliseconds = 3_000
        static let backOffFirst: Milliseconds = 500
        static let backOffMost: Milliseconds = 5_000
        /// A connection the server ends this soon counts as a failed try.
        static let shortLife: Milliseconds = 5_000
    }

    /// `build` is "ios-1.0.0(1)". `random` gives numbers from 0 to 1 for the jitter of the back-off.
    public init(
        url: URL, build: String, tokens: any SocketTokenSource, transport: any SocketTransport = URLSessionSocketTransport(),
        time: any RealtimeTime = SystemTime.shared, network: (any NetworkPathWatching)? = nil,
        random: @escaping () -> Double = { Double.random(in: 0..<1) }
    ) {
        self.url = Self.endpoint(url)
        self.build = String(build.prefix(40))
        self.tokens = tokens
        self.transport = transport
        self.time = time
        self.random = random
        serverClock = SyncedServerClock(time: time)
        network?.start { [weak self] in self?.pathChanged($0) }
    }

    /// The connection of the app.
    public convenience init(config: AppConfig, api: any APIClientProtocol) {
        self.init(
            url: config.socketURL, build: "ios-\(config.version)(\(config.build))", tokens: APISocketTokenSource(api: api),
            network: SystemNetworkPath())
    }

    static func endpoint(_ base: URL) -> URL {
        var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) ?? URLComponents()
        parts.path = "/socket.io/"
        parts.queryItems = [URLQueryItem(name: "EIO", value: "4"), URLQueryItem(name: "transport", value: "websocket")]
        return parts.url ?? base
    }

    // MARK: RealtimeProtocol

    public func hold(_ kind: RealtimeHoldKind) -> RealtimeHold {
        holds[kind, default: 0] += 1
        ensure()
        let released = Once()
        return RealtimeHold(kind: kind) { [weak self] in
            guard released.first() else { return }
            Task { @MainActor in self?.release(kind) }
        }
    }

    private func release(_ kind: RealtimeHoldKind) {
        let left = (holds[kind] ?? 0) - 1
        holds[kind] = left > 0 ? left : nil
        if holds.isEmpty { stop() }
    }

    public func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent> {
        AsyncStream { continuation in
            let subscription = on(names) { continuation.yield($0) }
            continuation.onTermination = { _ in Task { @MainActor in subscription.cancel() } }
        }
    }

    public func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue {
        switch try await command(name, payload, timeout: timeout) {
        case .ok(let body): return body
        case .refused(let e): throw RealtimeError(code: e.code.rawValue, message: e.message ?? "", details: e.body)
        }
    }

    public func send(_ name: String, _ payload: JSONValue) {
        guard status == .live else { return }
        session?.send(name, payload)
    }

    public func reconnect() {
        guard wantsSocket, status != .upgradeRequired else { return }
        if auth == .failed { auth = .ok }
        if let session, session.isConnected, !session.isSilent { return }
        connectNow()
    }

    // MARK: RealtimeSocket

    public func command(_ name: String, _ payload: JSONValue, timeout: Duration) async throws(RealtimeError) -> Ack {
        guard status == .live, let session else { throw .notConnected }
        let result: Result<Ack, RealtimeError> = await withCheckedContinuation { continuation in
            session.command(name, payload, timeout: timeout.milliseconds) { continuation.resume(returning: $0) }
        }
        return try result.get()
    }

    public func on(_ names: Set<String>, _ handler: @escaping @MainActor (RealtimeEvent) -> Void) -> RealtimeSubscription {
        #if DEBUG
        onListen?(names)
        #endif
        return events.add((names, handler))
    }

    #if DEBUG
    /// For fixture mode: somebody starts to listen.
    @ObservationIgnored var onListen: ((Set<String>) -> Void)?
    #endif

    public func onStatus(_ handler: @escaping @MainActor (RealtimeStatus) -> Void) -> RealtimeSubscription {
        statusHandlers.add(handler)
    }

    public func onLifecycle(_ handler: @escaping @MainActor (RealtimeLifecycleEvent) -> Void) -> RealtimeSubscription {
        lifecycleHandlers.add(handler)
    }

    public func room(join: @escaping @MainActor () -> Void, leave: @escaping @MainActor () -> Void) -> RealtimeSubscription {
        let membership = rooms.add(join)
        if status == .live { join() }
        return RealtimeSubscription { [weak self] in
            membership.cancel()
            if self?.status == .live { leave() }
        }
    }

    @discardableResult
    public func refreshToken() async -> Bool {
        guard case .token(let fresh) = await fetchToken(force: true) else { return false }
        guard status == .live else { return true }
        armRefresh()
        return (try? await command("session:refresh_token", ["token": .string(fresh.token)]))?.isOK ?? false
    }

    // MARK: Session and app state

    /// Whether anybody holds the connection for something that must not break in the background.
    var hasCriticalHold: Bool { holds.keys.contains(where: \.isCritical) }

    /// Call it when a person signs in or out. Signing out leaves the rooms, closes the socket and forgets the token and
    /// everything known about the person's events.
    public func setSignedIn(_ signedIn: Bool) {
        guard signedIn == isSignedOut else { return }
        isSignedOut = !signedIn
        if signedIn { return ensure() }
        signOuts += 1
        tell(.signOut)
        stop()
        token = nil
        hello = nil
        lastUseq = 0
        auth = .ok
    }

    /// The app went to the background. The socket stays: the caller asked the system for time.
    public func enterBackground() { tell(.background) }

    /// The time in the background is over. A game keeps its socket: the server then notices late that the player is gone,
    /// which gives them longer to come back.
    public func suspend() {
        tell(.suspending)
        guard !holds.keys.contains(.game) else { return }
        isParked = true
        stop()
    }

    public func enterForeground() {
        isParked = false
        tell(.foreground)
        guard wantsSocket, status != .upgradeRequired else { return }
        if let session, session.isConnected, !session.isSilent { return }
        connectNow()
    }

    private func tell(_ event: RealtimeLifecycleEvent) { lifecycleHandlers.forEach { $0(event) } }

    // MARK: Connecting

    private var wantsSocket: Bool { !holds.isEmpty && !isParked && !isSignedOut }

    /// Opens a socket when one is wanted and none is on its way.
    private func ensure() {
        guard wantsSocket, session == nil, !isConnecting, retryTimer == nil, authTimer == nil, status != .upgradeRequired else { return }
        setStatus(path.isOnline ? .connecting : .offline)
        connect()
    }

    /// Drops whatever is there and tries at once, without back-off.
    private func connectNow() {
        dropSession()
        failures = 0
        if status == .live || status == .offline { setStatus(path.isOnline ? .reconnecting : .offline) }
        if status == .idle || status == .unauthorized { setStatus(path.isOnline ? .connecting : .offline) }
        connect()
    }

    private func connect(freshToken: Bool = false) {
        retryTimer?.cancel()
        retryTimer = nil
        authTimer?.cancel()
        authTimer = nil
        attempt += 1
        isConnecting = true
        let mine = attempt
        Task {
            let answer = await fetchToken(force: freshToken)
            guard mine == attempt else { return }
            isConnecting = false
            guard wantsSocket, session == nil else { return }
            switch answer {
            case .token(let t): open(t)
            case .refused: unauthorized()
            case .unavailable:
                if case .refreshing = auth { unauthorized() } else { retryLater() }
            }
        }
    }

    private func fetchToken(force: Bool) async -> SocketTokenAnswer {
        if !force, let token, Milliseconds(token.expiresAt * 1000) - Timing.refreshBefore > time.nowMs { return .token(token) }
        let asked = signOuts
        let answer = await tokens.fetch()
        guard asked == signOuts else { return .unavailable }
        if case .token(let t) = answer { token = t }
        return answer
    }

    private func open(_ token: SocketToken) {
        let next = SocketSession(
            channel: transport.open(url), auth: ["token": .string(token.token), "proto": 2, "build": .string(build)], time: time)
        next.onConnected = { [weak self] in self?.connected() }
        next.onEvent = { [weak self] in self?.received($0) }
        next.onEnd = { [weak self] in self?.ended($0) }
        session = next
        sessionInterface = path.interfaces.first
        next.start()
    }

    private func connected() {
        liveSince = time.nowMs
        if case .refreshing = auth {
            auth = .recovered
            time.after(Timing.recoveredShown) { [weak self] in if self?.auth == .recovered { self?.auth = .ok } }
        } else if auth == .failed {
            auth = .ok
        }
        setStatus(.live)
        armRefresh()
        rooms.forEach { $0() }
    }

    private func ended(_ ending: SocketSession.Ending) {
        session = nil
        refreshTimer?.cancel()
        let lived = liveSince.map { time.nowMs - $0 } ?? 0
        liveSince = nil
        if lived >= Timing.shortLife { failures = 0 }
        let down: RealtimeStatus = path.isOnline ? .reconnecting : .offline
        switch ending {
        case .refused("upgrade_required"):
            setStatus(.upgradeRequired)
        case .refused("unauthorized"):
            token = nil
            unauthorized()
        case .refused:
            setStatus(down)
            retryLater()
        case .kicked:
            // The token was taken back, or the server restarts: come back with a new one.
            setStatus(down)
            if lived < Timing.shortLife { retryLater(freshToken: true) } else { connect(freshToken: true) }
        case .lost:
            // A first connection that does not open is still "connecting".
            if status == .live { setStatus(down) }
            retryLater()
        }
    }

    private func retryLater(freshToken: Bool = false) {
        guard wantsSocket else { return }
        let base = min(Timing.backOffMost, Timing.backOffFirst << min(failures, 10))
        failures += 1
        let delay = min(Timing.backOffMost, Milliseconds(Double(base) * (0.5 + random())))
        retryTimer?.cancel()
        retryTimer = time.after(delay) { [weak self] in
            self?.retryTimer = nil
            self?.connect(freshToken: freshToken)
        }
    }

    /// The token was refused: ask for another every three seconds for two minutes.
    private func unauthorized() {
        setStatus(.unauthorized)
        let now = time.nowMs
        let since = if case .refreshing(_, let since) = auth { since } else { now }
        guard now - since <= Timing.authRetryFor else {
            auth = .failed
            return
        }
        auth = .refreshing(retryAt: now + Timing.authRetryEvery, since: since)
        authTimer?.cancel()
        authTimer = time.after(Timing.authRetryEvery) { [weak self] in
            self?.authTimer = nil
            self?.connect(freshToken: true)
        }
    }

    private func armRefresh() {
        refreshTimer?.cancel()
        guard let token else { return }
        let delay = max(Timing.refreshSoonest, Milliseconds(token.expiresAt * 1000) - Timing.refreshBefore - time.nowMs)
        refreshTimer = time.after(delay) { [weak self] in
            Task {
                guard let self, self.status == .live else { return }
                if await !self.refreshToken(), self.status == .live { self.armRefresh() }
            }
        }
    }

    private func dropSession() {
        attempt += 1
        isConnecting = false
        session?.close()
        session = nil
        refreshTimer?.cancel()
    }

    private func stop() {
        dropSession()
        retryTimer?.cancel()
        retryTimer = nil
        authTimer?.cancel()
        authTimer = nil
        failures = 0
        if status != .upgradeRequired { setStatus(.idle) }
    }

    private func setStatus(_ next: RealtimeStatus) {
        guard next != status else { return }
        status = next
        statusHandlers.forEach { $0(next) }
    }

    // MARK: The network

    private func pathChanged(_ next: NetworkPath) {
        let before = path
        path = next
        guard wantsSocket, status != .upgradeRequired, status != .idle else { return }
        guard next.isOnline else { return setStatus(.offline) }
        let isLive = session?.isConnected == true && session?.isSilent == false
        // The socket belongs to one interface. When that one is gone, nothing will come through it any more.
        let lostInterface = sessionInterface.map { !next.interfaces.contains($0) } ?? false
        if isLive, !lostInterface {
            if status == .offline { setStatus(.live) }
        } else if !before.isOnline || lostInterface {
            connectNow()
        }
    }

    // MARK: Events

    private func received(_ event: RealtimeEvent) {
        if let useq = event.payload["useq"]?.intValue, event.name != RealtimeEvent.hello { lastUseq = max(lastUseq, useq) }
        deliver(event)
        guard event.name == RealtimeEvent.hello, let boot = event.payload["bootId"]?.stringValue else { return }
        let useq = event.payload["useq"]?.intValue ?? 0
        let missed = Self.missedEvents(before: hello, bootId: boot, useq: useq, lastUseq: lastUseq)
        hello = (boot, useq)
        lastUseq = max(lastUseq, useq)
        if let now = event.payload["serverNow"]?.intValue { serverClock.seed(serverNow: now, sentAt: time.nowMs, receivedAt: time.nowMs) }
        if missed { deliver(RealtimeEvent(name: RealtimeEvent.resync, payload: .null)) }
    }

    private func deliver(_ event: RealtimeEvent) {
        events.forEach { if $0.names.isEmpty || $0.names.contains(event.name) { $0.run(event) } }
    }

    /// True when events for this user may have been lost: another server process answers, or its counter is further than the
    /// last event seen here. The first connection has missed nothing.
    static func missedEvents(before: (bootId: String, useq: Int)?, bootId: String, useq: Int, lastUseq: Int) -> Bool {
        guard let before else { return false }
        return before.bootId != bootId || useq > max(lastUseq, before.useq)
    }
}

/// Handlers in the order they were added. A handler may add or end handlers while it runs.
@MainActor
final class HandlerList<Handler> {
    private var items: [(id: Int, handler: Handler)] = []
    private var nextID = 0

    func add(_ handler: Handler) -> RealtimeSubscription {
        let id = nextID
        nextID += 1
        items.append((id, handler))
        return RealtimeSubscription { [weak self] in self?.items.removeAll { $0.id == id } }
    }

    func forEach(_ body: (Handler) -> Void) {
        for item in items where items.contains(where: { $0.id == item.id }) { body(item.handler) }
    }
}

/// True for the first caller only, from any thread.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var isUsed = false
    func first() -> Bool {
        lock.withLock {
            defer { isUsed = true }
            return !isUsed
        }
    }
}
