import Foundation
import Observation

/// The durable queue of graded training answers (docs/native/analysis/07 §9, `apps/web/lib/offline/outbox.ts`).
///
/// An answer is on the disk before `enqueue` returns and leaves it when the server gave a result for it, whatever that
/// result is. The server knows each answer by its id, so sending one twice is harmless.
@MainActor @Observable
public final class AttemptOutbox: OutboxProtocol, PersonBound {
    public private(set) var pendingCount = 0
    public private(set) var blockedBy: APIError?

    static let capacity = 500
    static let batchCount = 50
    static let batchBytes = 65_536
    /// Older answers say so, and the server refuses them.
    static let staleAfter: TimeInterval = 14 * 86_400
    static let sendsAtCount = 3
    static let sendsAfter = Duration.seconds(4)
    static let retries: [Duration] = [.seconds(1), .seconds(4), .seconds(15)]
    static let unauthorizedRetry = Duration.seconds(2)

    /// An entry and when it was queued, for the order of answers of the same moment.
    private struct Item: Codable, Hashable {
        var entry: OutboxEntry
        var at: Date
    }

    private static let file = "attempts"

    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let files: UserFiles
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let answers = Broadcast<OutboxReceipt>()
    @ObservationIgnored private var ref: String?
    @ObservationIgnored private var items: [Item] = []
    @ObservationIgnored private var sending: Task<Stop?, Never>?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var didRetryUnauthorized = false

    public init(
        api: any APIClientProtocol, files: UserFiles = .standard, clock: any Clock<Duration> = ContinuousClock(),
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.api = api
        self.files = files
        self.clock = clock
        self.now = now
    }

    public func receipts() -> AsyncStream<OutboxReceipt> { answers.stream() }

    public func enqueue(_ entry: OutboxEntry) async throws {
        guard let ref else { throw APIError(code: .unauthorized) }
        var next = items.filter { $0.entry.id != entry.id }
        next.append(Item(entry: entry, at: now()))
        if next.count > Self.capacity { next.removeFirst(next.count - Self.capacity) }
        try files.write(next, Self.file, of: ref)
        items = next
        pendingCount = next.count
        if next.count >= Self.sendsAtCount { Task { await run() } } else { schedule(after: Self.sendsAfter) }
    }

    public func flush() async {
        didRetryUnauthorized = false
        failures = 0
        await run()
    }

    // MARK: Sending

    /// Why sending stopped with answers left.
    private enum Stop {
        case retry(after: Duration?)
        case unauthorized
        case blocked
    }

    private func schedule(after delay: Duration) {
        timer?.cancel()
        timer = Task { [weak self, clock] in
            guard (try? await clock.sleep(for: delay)) != nil else { return }
            await self?.run()
        }
    }

    /// One at a time: a second caller waits for the first and then sends what came in between.
    private func run() async {
        while let sending { _ = await sending.value }
        guard let ref, !items.isEmpty else { return }
        timer?.cancel()
        // The task itself says that it is over, before anybody who waits for it goes on.
        let task = Task {
            defer { sending = nil }
            return await sendAll(ref)
        }
        sending = task
        let stop = await task.value
        guard ref == self.ref else { return }
        switch stop {
        case nil:
            failures = 0
            didRetryUnauthorized = false
        case .blocked: break
        case .unauthorized:
            guard !didRetryUnauthorized else { return }
            didRetryUnauthorized = true
            schedule(after: Self.unauthorizedRetry)
        case .retry(let wait):
            guard failures < Self.retries.count else { return }
            schedule(after: wait ?? Self.retries[failures])
            failures += 1
        }
    }

    private func sendAll(_ ref: String) async -> Stop? {
        while !items.isEmpty, ref == self.ref {
            let batch = nextBatch()
            do throws(APIError) {
                guard try await send(batch, ref) else { return .retry(after: nil) }
            } catch {
                guard isHere(ref) else { return nil }
                switch error.status {
                case 402:
                    blockedBy = error
                    return .blocked
                case 401: return .unauthorized
                case 400, 413, 422:
                    if let stop = await sendOneByOne(batch, ref) { return stop }
                default:
                    return error.code == .unauthorized ? .unauthorized : .retry(after: error.retryAfter)
                }
            }
        }
        return nil
    }

    /// The server refused the batch as a whole: one bad answer must not hold up the others. One that is refused alone
    /// is dropped.
    private func sendOneByOne(_ batch: [OutboxEntry], _ ref: String) async -> Stop? {
        for entry in batch {
            guard ref == self.ref else { return nil }
            do throws(APIError) {
                guard try await send([entry], ref) else { return .retry(after: nil) }
            } catch {
                guard isHere(ref) else { return nil }
                switch error.status {
                case 400, 413, 422:
                    ContractLog.refused("training answer", error)
                    remove([entry.id], ref)
                case 402:
                    blockedBy = error
                    return .blocked
                case 401: return .unauthorized
                default: return .retry(after: error.retryAfter)
                }
            }
        }
        return nil
    }

    /// Whether the person is still here for whom this task sends. It is cancelled when they leave, also when they come back.
    private func isHere(_ ref: String) -> Bool { ref == self.ref && !Task.isCancelled }

    /// False when the server answered without a result for any of them.
    private func send(_ batch: [OutboxEntry], _ ref: String) async throws(APIError) -> Bool {
        let answer = try await api.value(.sendAttempts(batch.map(\.attempt)))
        guard isHere(ref) else { return true }
        blockedBy = nil
        let done = Set((answer["results"]?.arrayValue ?? []).compactMap { $0["clientAttemptId"]?.stringValue })
        let sent = batch.map(\.id).filter(done.contains)
        guard !sent.isEmpty else { return false }
        remove(Set(sent), ref)
        answers.send(OutboxReceipt(data: answer))
        return true
    }

    /// Oldest first: the server replays them in order.
    private func nextBatch() -> [OutboxEntry] {
        let ordered = items.sorted { ($0.entry.reviewedAt, $0.at) < ($1.entry.reviewedAt, $1.at) }
        var batch: [OutboxEntry] = []
        // {"attempts":[]}
        var bytes = 15
        for item in ordered.prefix(Self.batchCount) {
            var entry = item.entry
            if now().timeIntervalSince(entry.reviewedAt) > Self.staleAfter, case .object(var attempt) = entry.attempt {
                attempt["stale"] = true
                entry.attempt = .object(attempt)
            }
            bytes += ((try? JSONEncoder.rc().encode(entry.attempt).count) ?? 0) + 1
            if !batch.isEmpty, bytes > Self.batchBytes { break }
            batch.append(entry)
        }
        return batch
    }

    private func remove(_ ids: Set<String>, _ ref: String) {
        items.removeAll { ids.contains($0.entry.id) }
        pendingCount = items.count
        if items.isEmpty { files.remove(Self.file, of: ref) } else { try? files.write(items, Self.file, of: ref) }
    }

    // MARK: The person

    public func personChanged(_ ref: String?) async {
        timer?.cancel()
        sending?.cancel()
        self.ref = ref
        items = ref.flatMap { files.read([Item].self, Self.file, of: $0) } ?? []
        pendingCount = items.count
        blockedBy = nil
        failures = 0
        didRetryUnauthorized = false
        if !items.isEmpty { schedule(after: .zero) }
    }

    public func finish() async { await flush() }

    public func forget(_ ref: String) async { files.remove(Self.file, of: ref) }
}
