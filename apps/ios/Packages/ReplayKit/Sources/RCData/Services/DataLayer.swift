import Foundation
import Network

/// Builds this module's part of the app and connects the pieces. The app target makes one at launch:
///
///     let data = DataLayer(config: config, auth: ClerkAuthProvider(…))
///     let services = AppServices(config: config, api: data.api, session: data.session, prefs: data.prefs, …)
///     data.start()
@MainActor
public final class DataLayer {
    public let api: APIClient
    public let session: SessionStore
    public let prefs: PreferencesStore
    public let outbox: AttemptOutbox
    public let writes: WriteQueue
    public let system: SystemStatusStore
    public let files: UserFiles

    private var tasks: [Task<Void, Never>] = []
    private var isStarted = false

    public init(
        config: AppConfig, auth: any AuthProviding, transport: any HTTPTransport = URLSessionTransport(),
        cacheFolder: URL = .cachesDirectory.appending(path: "api", directoryHint: .isDirectory), files: UserFiles = .standard,
        defaults: UserDefaults = .standard, now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.files = files
        api = APIClient(
            baseURL: config.apiBase, clientHeader: config.clientHeader, auth: auth, transport: transport, cacheFolder: cacheFolder, now: now)
        prefs = PreferencesStore(api: api, files: files, defaults: defaults)
        outbox = AttemptOutbox(api: api, files: files, now: now)
        writes = WriteQueue(api: api, files: files)
        system = SystemStatusStore(api: api, version: config.version)
        // The folder first, then the preferences: the colours of the first screen depend on them.
        session = SessionStore(api: api, auth: auth, parts: [PersonFolder(files), prefs, outbox, writes], defaults: defaults)
    }

    /// Restores the session and starts to listen.
    public func start(watchesNetwork: Bool = true) {
        guard !isStarted else { return }
        isStarted = true
        system.start(api.signals.stream())
        session.start()
        tasks.append(Task { [system] in await system.refreshIfStale() })
        guard watchesNetwork else { return }
        let online = Self.reconnects()
        tasks.append(Task { [weak self] in for await _ in online { await self?.sendWaiting() } })
    }

    /// Follows the events of the person's room on the socket that change what this module holds.
    public func listen(to realtime: any RealtimeProtocol) {
        let events = realtime.events(["prefs:updated", "entitlement:changed", "profile:updated"])
        tasks.append(
            Task { [weak self] in
                for await event in events {
                    guard let self else { return }
                    switch event.name {
                    case "prefs:updated": await prefs.refresh(ifOlderThan: event.payload["version"]?.intValue)
                    case "entitlement:changed":
                        await api.markStale(["/api/billing/", "/api/me"])
                        try? await session.refresh()
                        // Answers that waited for a membership.
                        await sendWaiting()
                    default:
                        await api.markStale(["/api/me", "/api/players/"])
                        try? await session.refresh()
                    }
                }
            })
    }

    /// Everything that waits on this device goes out: online again, in front again, or on the way to the background.
    public func sendWaiting() async {
        async let settings: Void = prefs.flush()
        async let answers: Void = outbox.flush()
        async let others: Void = writes.flush()
        _ = await (settings, answers, others)
    }

    /// The app came to the front.
    public func becameActive() async {
        async let notice: Void = system.refreshIfStale()
        await session.refreshIfStale()
        await sendWaiting()
        await notice
    }

    /// Each time the connection is back.
    private static func reconnects() -> AsyncStream<Void> {
        AsyncStream { reader in
            let monitor = NWPathMonitor()
            // Only touched on the monitor's own queue.
            nonisolated(unsafe) var wasOnline = true
            monitor.pathUpdateHandler = { path in
                let isOnline = path.status == .satisfied
                if isOnline, !wasOnline { reader.yield() }
                wasOnline = isOnline
            }
            reader.onTermination = { _ in monitor.cancel() }
            monitor.start(queue: DispatchQueue(label: "rc.network"))
        }
    }
}
