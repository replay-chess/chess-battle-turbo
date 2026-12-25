import Foundation
import os

@testable import RCData

/// A clock that stands still until a test moves it. It remembers how long each sleeper wanted to sleep.
final class TestClock: Clock, Sendable {
    struct Instant: InstantProtocol {
        var offset: Duration = .zero
        func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
        func duration(to other: Instant) -> Duration { other.offset - offset }
        static func < (a: Instant, b: Instant) -> Bool { a.offset < b.offset }
    }

    private struct State {
        var now = Instant()
        var sleepers: [UUID: (until: Instant, wake: CheckedContinuation<Void, any Error>)] = [:]
        var asked: [Duration] = []
    }

    private let state = OSAllocatedUnfairLock(uncheckedState: State())
    /// Sleeps end at once, and time moves by their length.
    private let runsByItself: Bool

    init(runsByItself: Bool = false) { self.runsByItself = runsByItself }

    var now: Instant { state.withLock { $0.now } }
    var minimumResolution: Duration { .zero }
    /// Every length that was asked for, in order.
    var asked: [Duration] { state.withLock { $0.asked } }
    var sleeping: Int { state.withLock { $0.sleepers.count } }

    func sleep(until deadline: Instant, tolerance: Duration?) async throws {
        try Task.checkCancellation()
        if runsByItself {
            state.withLock {
                $0.asked.append($0.now.duration(to: deadline))
                $0.now = max($0.now, deadline)
            }
            await Task.yield()
            return
        }
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (wake: CheckedContinuation<Void, any Error>) in
                let isCancelled = Task.isCancelled
                state.withLockUnchecked {
                    $0.asked.append($0.now.duration(to: deadline))
                    if deadline <= $0.now { wake.resume() } else if isCancelled { wake.resume(throwing: CancellationError()) } else {
                        $0.sleepers[id] = (deadline, wake)
                    }
                }
            }
        } onCancel: {
            state.withLockUnchecked { $0.sleepers.removeValue(forKey: id) }?.wake.resume(throwing: CancellationError())
        }
    }

    func advance(by duration: Duration) {
        let due = state.withLockUnchecked { s in
            s.now = s.now.advanced(by: duration)
            let due = s.sleepers.filter { $0.value.until <= s.now }
            for id in due.keys { s.sleepers.removeValue(forKey: id) }
            return due.values.map(\.wake)
        }
        for wake in due { wake.resume() }
    }
}

/// A server made of closures.
final class StubTransport: HTTPTransport {
    struct Reply: Sendable {
        var status = 200
        var headers: [String: String] = [:]
        var body = Data()
        var error: URLError.Code?
        /// The pieces of a stream, each after a wait on the test's clock.
        var pieces: [(after: Duration, text: String)] = []
        var cutsOff = false

        static func json(_ text: String, status: Int = 200, etag: String? = nil, _ headers: [String: String] = [:]) -> Reply {
            var headers = headers
            headers["Content-Type"] = "application/json"
            if let etag { headers["ETag"] = etag }
            return Reply(status: status, headers: headers, body: Data(text.utf8))
        }
        static func data(_ json: String, etag: String? = nil, _ headers: [String: String] = [:]) -> Reply {
            .json(#"{"data":\#(json)}"#, etag: etag, headers)
        }
        static func error(_ status: Int, _ code: String, _ more: String = "") -> Reply {
            .json(#"{"error":{"code":"\#(code)","message":"No.","requestId":"r1"\#(more)}}"#, status: status)
        }
        static func fails(_ code: URLError.Code) -> Reply { Reply(error: code) }
        static func events(_ pieces: [(after: Duration, text: String)], cutsOff: Bool = false) -> Reply {
            Reply(headers: ["Content-Type": "text/event-stream; charset=utf-8"], pieces: pieces, cutsOff: cutsOff)
        }
    }

    typealias Handler = @Sendable (_ request: URLRequest, _ number: Int) async throws -> Reply

    private struct State {
        var handler: Handler
        var requests: [URLRequest] = []
    }
    private let state: OSAllocatedUnfairLock<State>
    private let clock: any Clock<Duration>

    init(clock: any Clock<Duration> = ContinuousClock(), _ handler: @escaping Handler) {
        self.clock = clock
        state = OSAllocatedUnfairLock(uncheckedState: State(handler: handler))
    }

    convenience init(clock: any Clock<Duration> = ContinuousClock(), replies: [Reply]) {
        self.init(clock: clock) { _, number in replies[min(number, replies.count - 1)] }
    }

    var requests: [URLRequest] { state.withLockUnchecked { $0.requests } }
    var lines: [String] { requests.map { "\($0.httpMethod!) \($0.url!.path())" } }

    func handle(_ handler: @escaping Handler) { state.withLockUnchecked { $0.handler = handler } }

    private func reply(_ request: URLRequest) async throws -> (Reply, HTTPURLResponse) {
        let (handler, number) = state.withLockUnchecked { s in
            defer { s.requests.append(request) }
            return (s.handler, s.requests.count)
        }
        let reply = try await handler(request, number)
        if let error = reply.error { throw URLError(error) }
        return (reply, HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)!)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (reply, http) = try await reply(request)
        return (reply.body, http)
    }

    func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse) {
        let (reply, http) = try await reply(request)
        let clock = clock
        return (
            AsyncThrowingStream { reader in
                let task = Task {
                    if reply.pieces.isEmpty { reader.yield(reply.body) }
                    for piece in reply.pieces {
                        if piece.after > .zero { guard (try? await clock.sleep(for: piece.after)) != nil else { return } }
                        reader.yield(Data(piece.text.utf8))
                    }
                    reader.finish(throwing: reply.cutsOff ? URLError(.networkConnectionLost) : nil)
                }
                reader.onTermination = { _ in task.cancel() }
            }, http
        )
    }
}

/// A session of Clerk.
final class StubAuth: AuthProviding {
    struct State {
        var user: String?
        /// The tokens given out, in order; the last one repeats.
        var tokens: [String]
        var asked: [Bool] = []
        var signOutFails = false
        var signOuts = 0
        /// Runs before the session ends: a slow connection.
        var holdsSignOut: (@Sendable () async -> Void)?
    }
    let state: OSAllocatedUnfairLock<State>
    private let changes = Broadcast<Bool>()

    init(user: String? = "user_a", tokens: [String]? = nil) {
        state = OSAllocatedUnfairLock(initialState: State(user: user, tokens: tokens ?? [Self.token("user_a")]))
    }

    /// A token as Clerk's: only its `sub` is ever read.
    static func token(_ subject: String, _ mark: String = "x") -> String {
        let payload = Data(#"{"sub":"\#(subject)","mark":"\#(mark)"}"#.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return "e30.\(payload).c2ln"
    }

    func token(forceRefresh: Bool) async throws -> String? {
        state.withLock { s in
            s.asked.append(forceRefresh)
            guard s.user != nil else { return nil }
            return s.tokens.count > 1 ? s.tokens.removeFirst() : s.tokens.first
        }
    }
    func userID() async -> String? { state.withLock { $0.user } }

    func signedInStates() -> AsyncStream<Bool> {
        let later = changes.stream()
        let first = state.withLock { $0.user != nil }
        return AsyncStream { reader in
            reader.yield(first)
            let task = Task { for await state in later { reader.yield(state) } }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    func signOut() async throws {
        let (user, hold) = state.withLock { ($0.user, $0.holdsSignOut) }
        await hold?()
        let isOver = try state.withLock { s in
            s.signOuts += 1
            if s.signOutFails { throw URLError(.notConnectedToInternet) }
            // Somebody else came in the meantime.
            guard s.user == user else { return false }
            s.user = nil
            return true
        }
        if isOver { changes.send(false) }
    }

    func signIn(_ user: String) {
        state.withLock {
            $0.user = user
            $0.tokens = [Self.token(user)]
        }
        changes.send(true)
    }

    func expire() {
        state.withLock { $0.user = nil }
        changes.send(false)
    }
}

extension URL {
    static func temporaryFolder() -> URL { .temporaryDirectory.appending(path: "rc-tests-\(UUID().uuidString)", directoryHint: .isDirectory) }
}

extension UserDefaults {
    static func temporary() -> UserDefaults { UserDefaults(suiteName: "rc-tests-\(UUID().uuidString)")! }
}

func client(
    _ transport: any HTTPTransport, auth: any AuthProviding = StubAuth(), folder: URL = .temporaryFolder(),
    clock: any Clock<Duration> = TestClock(runsByItself: true), now: @escaping @Sendable () -> Date = { Date() }
) -> APIClient {
    APIClient(
        baseURL: URL(string: "https://api.example")!, clientHeader: "ios/1.2.0 (57)", auth: auth, transport: transport, cacheFolder: folder,
        clock: clock, jitter: { 1 }, now: now)
}

/// Waits until something is true, at most a minute: the tests of the whole package run at once.
@MainActor
func until(_ isTrue: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + .seconds(60)
    while !isTrue() {
        if ContinuousClock.now > end { return false }
        try? await Task.sleep(for: .milliseconds(2))
    }
    return true
}

/// Lets everything that can run now run.
func settle() async { try? await Task.sleep(for: .milliseconds(30)) }

extension AsyncStream where Element: Sendable {
    /// The next `count` elements.
    func first(_ count: Int) async -> [Element] {
        var all: [Element] = []
        for await element in self {
            all.append(element)
            if all.count == count { break }
        }
        return all
    }
}
