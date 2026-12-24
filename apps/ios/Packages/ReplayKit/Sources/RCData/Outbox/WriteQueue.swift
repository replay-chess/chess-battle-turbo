import Foundation
import Observation

/// A write that must arrive, later if not now. The server has to accept it more than once: lesson progress, an opening
/// drill, a finished review, a game checkpoint.
public struct QueuedWrite: Codable, Hashable, Sendable, Identifiable {
    /// Writing the same id again replaces the older one, for bodies that hold the whole state: "review/<ref>".
    public var id: String
    public var method: String
    public var path: String
    public var body: JSONValue
    /// `APIRequest.invalidates`
    public var invalidates: [String]
    public var at: Date

    /// Its idempotency key is not kept: these endpoints know a repeated body by its own ids.
    public init<Value>(id: String, _ request: APIRequest<Value>, at: Date = Date()) throws {
        self.id = id
        method = request.method.rawValue
        path = request.path
        body = try request.body.map { try JSONValue(encoding: $0) } ?? .object([:])
        invalidates = request.invalidates
        self.at = at
    }
}

/// What the server said about a queued write.
public enum QueuedWriteResult: Hashable, Sendable {
    /// The answer's `data`.
    case sent(id: String, data: JSONValue)
    /// The server will never take it (400, 404, 409 and the like). It is gone from the queue.
    case refused(id: String, APIError)
}

/// The durable queue of such writes, one per person, sent in the order they came.
@MainActor
public protocol WriteQueueProtocol: AnyObject, Observable, Sendable {
    var pending: [QueuedWrite] { get }
    /// Returns after the write is on disk, and starts to send.
    func enqueue(_ write: QueuedWrite) async throws
    func remove(_ id: String) async
    /// Tries to send everything now.
    func flush() async
    /// Each result, from now on.
    func results() -> AsyncStream<QueuedWriteResult>
}

extension WriteQueueProtocol {
    /// Queues a write and waits for its result, at most `limit`: "Finish Lesson" waits three seconds. Nil = saved on this
    /// device, not sent yet.
    public func deliver(_ write: QueuedWrite, within limit: Duration = .seconds(3)) async throws -> QueuedWriteResult? {
        let results = results()
        try await enqueue(write)
        return await withTaskGroup(of: QueuedWriteResult?.self) { group in
            group.addTask {
                for await result in results {
                    switch result {
                    case .sent(let id, _), .refused(let id, _): if id == write.id { return result }
                    }
                }
                return nil
            }
            group.addTask {
                try? await Task.sleep(for: limit)
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }
}

@MainActor @Observable
public final class WriteQueue: WriteQueueProtocol, PersonBound {
    public private(set) var pending: [QueuedWrite] = []

    static let capacity = 500
    static let retries: [Duration] = [.seconds(1), .seconds(4), .seconds(15)]
    private static let file = "writes"

    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let files: UserFiles
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let answers = Broadcast<QueuedWriteResult>()
    @ObservationIgnored private var ref: String?
    @ObservationIgnored private var sending: Task<Duration?, Never>?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var failures = 0

    public init(api: any APIClientProtocol, files: UserFiles = .standard, clock: any Clock<Duration> = ContinuousClock()) {
        self.api = api
        self.files = files
        self.clock = clock
    }

    public func results() -> AsyncStream<QueuedWriteResult> { answers.stream() }

    public func enqueue(_ write: QueuedWrite) async throws {
        guard let ref else { throw APIError(code: .unauthorized) }
        var next = pending.filter { $0.id != write.id }
        next.append(write)
        if next.count > Self.capacity { next.removeFirst(next.count - Self.capacity) }
        try files.write(next, Self.file, of: ref)
        pending = next
        Task { await run() }
    }

    public func remove(_ id: String) async {
        guard let ref else { return }
        drop(ref) { $0.id == id }
    }

    public func flush() async {
        failures = 0
        await run()
    }

    private func run() async {
        while let sending { _ = await sending.value }
        guard let ref, !pending.isEmpty else { return }
        timer?.cancel()
        // The task itself says that it is over, before anybody who waits for it goes on.
        let task = Task {
            defer { sending = nil }
            return await sendAll(ref)
        }
        sending = task
        let wait = await task.value
        guard ref == self.ref, let wait else { return }
        timer = Task { [weak self, clock] in
            guard (try? await clock.sleep(for: wait)) != nil else { return }
            await self?.run()
        }
    }

    /// How long to wait before the next try; nil = nothing left, or wait for the next reason to send.
    private func sendAll(_ ref: String) async -> Duration? {
        while let write = pending.first, ref == self.ref {
            let request = APIRequest<JSONValue>(
                HTTPMethod(rawValue: write.method) ?? .post, write.path, body: write.body, cache: .none, invalidates: write.invalidates)
            do throws(APIError) {
                let data: JSONValue
                do throws(APIError) {
                    data = try await api.value(request)
                } catch where error.code == .contractMismatch && error.status == 204 {
                    data = .null
                }
                guard isHere(ref) else { return nil }
                failures = 0
                drop(ref) { $0 == write }
                answers.send(.sent(id: write.id, data: data))
            } catch {
                guard isHere(ref) else { return nil }
                switch error.status {
                case 400, 403, 404, 409, 410, 413, 422:
                    if error.code == .inFlight { return error.retryAfter ?? .seconds(2) }
                    drop(ref) { $0 == write }
                    answers.send(.refused(id: write.id, error))
                // Kept until the person signs in or renews.
                case 401, 402: return nil
                default:
                    guard failures < Self.retries.count else { return nil }
                    failures += 1
                    return error.retryAfter ?? Self.retries[failures - 1]
                }
            }
        }
        return nil
    }

    /// Whether the person is still here for whom this task sends. It is cancelled when they leave, also when they come back.
    private func isHere(_ ref: String) -> Bool { ref == self.ref && !Task.isCancelled }

    private func drop(_ ref: String, _ isMeant: (QueuedWrite) -> Bool) {
        pending.removeAll(where: isMeant)
        if pending.isEmpty { files.remove(Self.file, of: ref) } else { try? files.write(pending, Self.file, of: ref) }
    }

    // MARK: The person

    public func personChanged(_ ref: String?) async {
        timer?.cancel()
        sending?.cancel()
        self.ref = ref
        pending = ref.flatMap { files.read([QueuedWrite].self, Self.file, of: $0) } ?? []
        failures = 0
        if !pending.isEmpty { Task { await run() } }
    }

    public func finish() async { await flush() }

    public func forget(_ ref: String) async { files.remove(Self.file, of: ref) }
}

/// Keeps nothing: outside the app.
@MainActor @Observable
public final class UnavailableWriteQueue: WriteQueueProtocol {
    public init() {}
    public var pending: [QueuedWrite] { [] }
    public func enqueue(_ write: QueuedWrite) async throws { throw APIError(code: .unavailable) }
    public func remove(_ id: String) async {}
    public func flush() async {}
    public func results() -> AsyncStream<QueuedWriteResult> { AsyncStream { $0.finish() } }
}
