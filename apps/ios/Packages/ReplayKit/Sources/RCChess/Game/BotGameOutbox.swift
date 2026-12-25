import Foundation

/// Where the journals of bot games are kept: one place per user.
public protocol BotGameStore: Sendable {
    /// Nil when there is none, or it cannot be read.
    func journal(_ ref: String) -> BotGameJournal?
    /// A failure is not reported: the game goes on, and the server has the checkpoints.
    func save(_ journal: BotGameJournal, for ref: String)
    func remove(_ ref: String)
    /// The games with a journal, readable or not.
    func refs() -> [String]
}

/// One small JSON file per game, replaced as a whole.
public struct BotGameFiles: BotGameStore {
    private let folder: URL

    /// Give each user a folder of their own.
    public init(folder: URL) { self.folder = folder }

    private func file(_ ref: String) -> URL? {
        let name = ref.addingPercentEncoding(
            withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_")))
        return name.flatMap { $0.isEmpty ? nil : folder.appending(path: "\($0).json") }
    }

    public func journal(_ ref: String) -> BotGameJournal? {
        guard let file = file(ref), let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(BotGameJournal.self, from: data)
    }

    public func save(_ journal: BotGameJournal, for ref: String) {
        guard let file = file(ref), let data = try? JSONEncoder().encode(journal) else { return }
        // Not the folder above it: that is the person's, and it is gone after they signed out.
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        try? data.write(to: file, options: .atomic)
    }

    public func remove(_ ref: String) {
        if let file = file(ref) { try? FileManager.default.removeItem(at: file) }
    }

    public func refs() -> [String] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }
            .compactMap { $0.deletingPathExtension().lastPathComponent.removingPercentEncoding }.sorted()
    }
}

/// What became of a finished game that was sent.
public enum BotGameDelivery: Hashable, Sendable {
    /// The server has it, now or from an earlier try.
    case saved
    /// The server will never take it. Load the server's game instead.
    case refused
    /// No connection, a server error, or no membership now. It is tried again later.
    case failed

    /// - Parameter status: of the HTTP answer; nil without one.
    public init(status: Int?) {
        switch status {
        case .some(200..<300): self = .saved
        case 403, 404, 409, 422: self = .refused
        default: self = .failed
        }
    }
}

/// Finished bot games on their way to the server. Keep one per signed-in user, and call `flush()` when the app starts
/// and when the network returns.
@MainActor
public final class BotGameOutbox {
    /// Sends one completion, once.
    public typealias Send = @Sendable (_ ref: String, _ completion: BotGameCompletion) async -> BotGameDelivery

    /// What `flush()` did, by game.
    public struct Flushed: Hashable, Sendable {
        public var sent: [String] = []
        public var refused: [String] = []
        public var kept: [String] = []
        /// Unreadable, already answered, or untouched for a week.
        public var pruned: [String] = []
    }

    let store: any BotGameStore
    private let send: Send
    private let time: BotGameTime
    /// Games on the screen send their own end.
    private var owners: [String: BotGame] = [:]
    private var sending: Set<String> = []
    private var flushing: Task<Flushed, Never>?

    static let retries: [Milliseconds] = [1_000, 4_000, 15_000]
    /// The server has given up such games.
    private static let staleAfter = 7 * 24 * 3_600_000

    public init(store: any BotGameStore, time: BotGameTime = .device, send: @escaping Send) {
        self.store = store
        self.time = time
        self.send = send
    }

    /// Sends the end of a game now, and again after 1, 4 and 15 seconds when it fails.
    func deliver(_ completion: BotGameCompletion, of ref: String) async -> BotGameDelivery {
        guard sending.insert(ref).inserted else { return .failed }
        defer { sending.remove(ref) }
        for pause in Self.retries {
            let delivery = await send(ref, completion)
            if delivery != .failed { return delivery }
            guard (try? await time.sleep(pause)) != nil else { return .failed }
        }
        return await send(ref, completion)
    }

    /// Sends what is waiting, one try each, and tidies up. A second call joins the first.
    @discardableResult
    public func flush() async -> Flushed {
        if let flushing { return await flushing.value }
        let task = Task { await flushOnce() }
        flushing = task
        defer { flushing = nil }
        return await task.value
    }

    private func flushOnce() async -> Flushed {
        var result = Flushed()
        for ref in store.refs() {
            guard let journal = store.journal(ref) else {
                store.remove(ref)
                result.pruned.append(ref)
                continue
            }
            let isOpen = owners[ref] != nil
            guard let completion = journal.pendingComplete, !journal.completeAcked else {
                if journal.completeAcked, isOpen {
                    result.kept.append(ref)
                } else if journal.completeAcked || (!isOpen && journal.updatedAt < time.now() - Self.staleAfter) {
                    store.remove(ref)
                    result.pruned.append(ref)
                }
                continue
            }
            guard !isOpen, sending.insert(ref).inserted else {
                result.kept.append(ref)
                continue
            }
            let delivery = await send(ref, completion)
            sending.remove(ref)
            switch delivery {
            case .saved: result.sent.append(ref)
            case .refused: result.refused.append(ref)
            case .failed: result.kept.append(ref)
            }
            if delivery != .failed { store.remove(ref) }
        }
        return result
    }

    /// Games on this device only that are not over, the latest first: open one with `BotGame(_:services:)`.
    public var unfinishedDeviceGames: [BotGameSnapshot] {
        store.refs().compactMap(store.journal).filter { $0.pendingComplete == nil && $0.deviceGame != nil }
            .sorted { $0.updatedAt > $1.updatedAt }.compactMap(\.deviceGame)
    }

    // MARK: Open games

    /// The newest screen of a game owns it; the one before stops.
    func claim(_ ref: String, for game: BotGame) {
        let previous = owners.updateValue(game, forKey: ref)
        if let previous, previous !== game { previous.loseToAnotherWindow() }
    }

    func release(_ ref: String, by game: BotGame) {
        if owners[ref] === game { owners[ref] = nil }
    }
}

/// The clock of bot games, for tests to replace.
public struct BotGameTime: Sendable {
    /// Milliseconds since 1970. It must not jump while a game runs.
    public var now: @Sendable () -> Milliseconds
    public var sleep: @Sendable (Milliseconds) async throws -> Void

    public init(
        now: @escaping @Sendable () -> Milliseconds, sleep: @escaping @Sendable (Milliseconds) async throws -> Void
    ) {
        self.now = now
        self.sleep = sleep
    }

    /// Starts from the device's time and then counts steadily, also while the device sleeps, whatever happens to the
    /// device's clock.
    public static let device: BotGameTime = {
        let start = ContinuousClock.now
        let startOfClock = Milliseconds((Date().timeIntervalSince1970 * 1000).rounded())
        return BotGameTime(
            now: {
                let (seconds, attoseconds) = (ContinuousClock.now - start).components
                return startOfClock + Milliseconds(seconds) * 1000 + Milliseconds(attoseconds / 1_000_000_000_000_000)
            },
            sleep: { try await Task.sleep(for: .milliseconds($0)) })
    }()
}
