import Foundation
import Observation
import Testing
import os

@testable import RCData

typealias Reply = StubTransport.Reply

/// The good answers of a small server, by method and path. A test replaces what it needs.
final class Server: Sendable {
    typealias Answer = @Sendable (URLRequest, _ number: Int) async throws -> Reply
    private let answers = OSAllocatedUnfairLock<[String: Answer]>(initialState: [:])
    private let counts = OSAllocatedUnfairLock<[String: Int]>(initialState: [:])

    func on(_ line: String, _ answer: @escaping Answer) { answers.withLock { $0[line] = answer } }
    func on(_ line: String, _ reply: Reply) { on(line) { _, _ in reply } }

    func transport(clock: any Clock<Duration> = ContinuousClock()) -> StubTransport {
        StubTransport(clock: clock) { [self] request, _ in
            let line = "\(request.httpMethod!) \(request.url!.path())"
            let number = counts.withLock { s in
                defer { s[line, default: 0] += 1 }
                return s[line, default: 0]
            }
            guard let answer = answers.withLock({ $0[line] }) else { return .error(404, "not_found") }
            return try await answer(request, number)
        }
    }

    static func body(_ request: URLRequest) -> JSONValue {
        (try? JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())) ?? .null
    }
}

/// `/api/me` for a person of the recorded answers, with another `ref`.
@MainActor func meAnswer(_ ref: String, member: Bool = true) throws -> Reply {
    var me = try #require((member ? FixtureViewer.member : .nonmember).me)
    me.user.ref = ref
    return .data(String(decoding: try JSONEncoder.rc().encode(me), as: UTF8.self))
}

@MainActor @Suite("Training answers wait on the device")
struct OutboxTests {
    let files = UserFiles(root: .temporaryFolder())
    let clock = TestClock()
    let server = Server()
    static let day = Date(timeIntervalSince1970: 1_798_137_000)

    func outbox(_ transport: StubTransport, now: Date = day) -> AttemptOutbox {
        AttemptOutbox(api: client(transport), files: files, clock: clock, now: { now })
    }

    func entry(_ number: Int, note: String = "", at: Date = day) -> OutboxEntry {
        let id = String(format: "00000000-0000-4000-8000-%012d", number)
        return OutboxEntry(id: id, reviewedAt: at.addingTimeInterval(Double(number)), attempt: ["clientAttemptId": .string(id), "note": .string(note)])
    }

    /// Everything is taken.
    static let takesAll: Server.Answer = { request, _ in
        let results = (Server.body(request)["attempts"]?.arrayValue ?? []).map { attempt -> JSONValue in
            ["clientAttemptId": attempt["clientAttemptId"] ?? .null, "status": "applied"]
        }
        return .data(String(decoding: try JSONEncoder().encode(JSONValue.object(["results": .array(results)])), as: UTF8.self))
    }

    func sent(_ transport: StubTransport) -> [[Int]] {
        transport.requests.map { (Server.body($0)["attempts"]?.arrayValue ?? []).compactMap { Int($0["clientAttemptId"]?.stringValue?.suffix(12) ?? "") } }
    }

    @Test("an answer survives the end of the app and is sent at the next start")
    func survives() async throws {
        let offline = StubTransport(replies: [.fails(.notConnectedToInternet)])
        let first = outbox(offline)
        await first.personChanged("a")
        try await first.enqueue(entry(1))
        #expect(first.pendingCount == 1)

        server.on("POST /api/train/attempts", Self.takesAll)
        let transport = server.transport()
        let second = outbox(transport)
        await second.personChanged("a")
        #expect(second.pendingCount == 1)
        #expect(await until { second.pendingCount == 0 })
        #expect(sent(transport) == [[1]])
        let third = outbox(transport)
        await third.personChanged("a")
        #expect(third.pendingCount == 0)
    }

    @Test("the oldest first; the same id replaces; each result, whatever it says, takes the answer off the list")
    func order() async throws {
        server.on("POST /api/train/attempts") { _, _ in
            .data(#"{"results":[{"clientAttemptId":"00000000-0000-4000-8000-000000000001","status":"duplicate"},{"clientAttemptId":"00000000-0000-4000-8000-000000000002","status":"rejected"}],"bankDue":3}"#)
        }
        let transport = server.transport()
        let box = outbox(transport)
        let receipts = box.receipts()
        await box.personChanged("a")
        try await box.enqueue(entry(2))
        try await box.enqueue(entry(1, note: "old"))
        try await box.enqueue(entry(1, note: "new"))
        #expect(box.pendingCount == 2)
        await box.flush()
        #expect(sent(transport) == [[1, 2]])
        #expect(Server.body(transport.requests[0])["attempts"]?.arrayValue?.first?["note"]?.stringValue == "new")
        #expect(box.pendingCount == 0)
        #expect(await receipts.first(1).first?.data["bankDue"]?.intValue == 3)
    }

    @Test("three answers go at once, fewer wait four seconds")
    func timing() async throws {
        server.on("POST /api/train/attempts", Self.takesAll)
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        try await box.enqueue(entry(2))
        #expect(await until { clock.sleeping == 1 })
        #expect(transport.requests.isEmpty)
        clock.advance(by: .seconds(4))
        #expect(await until { box.pendingCount == 0 })
        #expect(sent(transport) == [[1, 2]])
        for n in 3...5 { try await box.enqueue(entry(n)) }
        #expect(await until { box.pendingCount == 0 })
        #expect(sent(transport).last == [3, 4, 5])
    }

    @Test("at most 50 answers and 64 KB in one request, 500 on the device")
    func limits() async throws {
        server.on("POST /api/train/attempts", .fails(.notConnectedToInternet))
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        for n in 1...503 { try await box.enqueue(entry(n)) }
        #expect(box.pendingCount == 500)
        await box.flush()
        server.on("POST /api/train/attempts", Self.takesAll)
        let before = transport.requests.count
        await box.flush()
        #expect(box.pendingCount == 0)
        let batches = Array(sent(transport)[before...])
        #expect(batches.map(\.count) == Array(repeating: 50, count: 10))
        #expect(batches.flatMap { $0 } == Array(4...503))

        let long = String(repeating: "x", count: 20_000)
        for n in 1...5 { try await box.enqueue(entry(n, note: long)) }
        await box.flush()
        #expect(box.pendingCount == 0)
        for request in transport.requests { #expect((request.httpBody?.count ?? 0) <= 65_536) }
    }

    @Test("an answer older than fourteen days says so")
    func stale() async throws {
        server.on("POST /api/train/attempts", Self.takesAll)
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1, at: Self.day.addingTimeInterval(-15 * 86_400)))
        try await box.enqueue(entry(2, at: Self.day.addingTimeInterval(-13 * 86_400)))
        await box.flush()
        let attempts = try #require(Server.body(transport.requests[0])["attempts"]?.arrayValue)
        #expect(attempts.map { $0["stale"]?.boolValue } == [true, nil])
    }

    @Test("402 keeps everything and says why, until an answer gets through")
    func blocked() async throws {
        server.on("POST /api/train/attempts", .error(402, "subscription_required", #","details":{"reason":"expired"}"#))
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        await box.flush()
        #expect(box.pendingCount == 1)
        #expect(box.blockedBy?.code == .subscriptionRequired)
        await settle()
        #expect(clock.sleeping == 0)
        server.on("POST /api/train/attempts", Self.takesAll)
        await box.flush()
        #expect(box.pendingCount == 0)
        #expect(box.blockedBy == nil)
    }

    @Test("after a failure it tries again after 1, 4 and 15 seconds, then waits for the next reason")
    func retries() async throws {
        server.on("POST /api/train/attempts", .error(500, "internal"))
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        await box.flush()
        for (n, wait) in [1, 4, 15].enumerated() {
            #expect(await until { clock.sleeping == 1 })
            #expect(clock.asked.last == .seconds(wait))
            #expect(transport.requests.count == n + 1)
            clock.advance(by: .seconds(wait))
            #expect(await until { transport.requests.count == n + 2 })
        }
        await settle()
        #expect(clock.sleeping == 0)
        #expect(box.pendingCount == 1)

        server.on("POST /api/train/attempts", .error(429, "rate_limited", #","retryAfterSec":7"#))
        await box.flush()
        #expect(await until { clock.asked.last == .seconds(7) })
    }

    @Test("401 is tried once more after two seconds")
    func unauthorized() async throws {
        server.on("POST /api/train/attempts", .error(401, "unauthorized"))
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        await box.flush()
        // The API client itself asks for a fresh token once.
        #expect(transport.requests.count == 2)
        #expect(await until { clock.asked.last == .seconds(2) && clock.sleeping == 1 })
        clock.advance(by: .seconds(2))
        #expect(await until { transport.requests.count == 4 })
        await settle()
        #expect(clock.sleeping == 0)
        #expect(box.pendingCount == 1)
    }

    @Test("one bad answer does not hold up the others", arguments: [400, 413, 422])
    func bad(_ status: Int) async throws {
        server.on("POST /api/train/attempts") { request, number in
            let text = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            return text.contains("bad") ? .error(status, "validation_failed") : try await Self.takesAll(request, number)
        }
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        try await box.enqueue(entry(2, note: "bad"))
        try await box.enqueue(entry(3))
        await box.flush()
        #expect(await until { box.pendingCount == 0 })
        #expect(sent(transport) == [[1, 2, 3], [1], [2], [3]])
    }

    @Test("answers without a result stay and are sent later")
    func partial() async throws {
        server.on("POST /api/train/attempts") { request, number in
            number == 0 ? .data(#"{"results":[]}"#) : try await Self.takesAll(request, number)
        }
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        await box.flush()
        #expect(box.pendingCount == 1)
        #expect(await until { clock.asked.last == .seconds(1) && clock.sleeping == 1 })
        clock.advance(by: .seconds(1))
        #expect(await until { box.pendingCount == 0 })
    }

    @Test("another person's answers wait untouched, and never go out with the wrong name")
    func people() async throws {
        server.on("POST /api/train/attempts", .fails(.notConnectedToInternet))
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        await box.personChanged("b")
        #expect(box.pendingCount == 0)
        server.on("POST /api/train/attempts", Self.takesAll)
        let before = transport.requests.count
        await box.flush()
        #expect(transport.requests.count == before)
        await box.personChanged("a")
        #expect(box.pendingCount == 1)
        await box.flush()
        #expect(box.pendingCount == 0)
        await box.personChanged(nil)
        await #expect(throws: APIError.self) { try await box.enqueue(entry(2)) }
    }

    @Test("many callers at once send each answer once and all come back", .timeLimit(.minutes(1)))
    func callers() async throws {
        server.on("POST /api/train/attempts") { request, number in
            await settle()
            return try await Self.takesAll(request, number)
        }
        let transport = server.transport()
        let box = outbox(transport)
        await box.personChanged("a")
        try await box.enqueue(entry(1))
        let tasks = (0..<20).map { n in
            Task {
                try await box.enqueue(entry(n + 2))
                await box.flush()
            }
        }
        for task in tasks { try await task.value }
        #expect(box.pendingCount == 0)
        #expect(sent(transport).flatMap { $0 }.sorted() == Array(1...21))
    }
}

@MainActor @Suite("Other writes that wait")
struct WriteQueueTests {
    let files = UserFiles(root: .temporaryFolder())
    let clock = TestClock()
    let server = Server()

    func write(_ id: String, _ path: String = "/api/x", n: Int = 1) throws -> QueuedWrite {
        try QueuedWrite(id: id, APIRequest<JSONValue>(.put, path, body: ["n": n], cache: .none))
    }

    @Test("sent in order, the same id replaces, refusals are reported and dropped")
    func order() async throws {
        server.on("PUT /api/x", .fails(.notConnectedToInternet))
        let transport = server.transport()
        let queue = WriteQueue(api: client(transport), files: files, clock: clock)
        await queue.personChanged("a")
        try await queue.enqueue(write("1", n: 1))
        #expect(await until { clock.sleeping == 1 })
        try await queue.enqueue(write("bad", "/api/gone"))
        try await queue.enqueue(write("1", n: 2))
        #expect(queue.pending.map(\.id) == ["bad", "1"])

        // The app ends here. The next one starts with a connection.
        let later = Server()
        later.on("PUT /api/x", .data(#"{"ok":true}"#))
        let next = later.transport()
        let restarted = WriteQueue(api: client(next), files: files, clock: clock)
        let stream = restarted.results()
        await restarted.personChanged("a")
        let results = await stream.first(2)
        guard case .refused(let id, let error)? = results.first else { return #expect(Bool(false), "not refused") }
        #expect(id == "bad")
        #expect(error.code == .notFound)
        #expect(results.last == .sent(id: "1", data: ["ok": true]))
        #expect(restarted.pending.isEmpty)
        #expect(next.lines == ["PUT /api/gone", "PUT /api/x"])
        #expect(Server.body(next.requests[1])["n"]?.intValue == 2)
    }

    @Test("a write can be waited for, but not for ever")
    func deliver() async throws {
        server.on("PUT /api/x", .data(#"{"ok":true}"#))
        let queue = WriteQueue(api: client(server.transport()), files: files, clock: clock)
        await queue.personChanged("a")
        #expect(try await queue.deliver(write("1"), within: .seconds(60)) == .sent(id: "1", data: ["ok": true]))
        server.on("PUT /api/x", .fails(.notConnectedToInternet))
        #expect(try await queue.deliver(write("2"), within: .milliseconds(50)) == nil)
        #expect(queue.pending.map(\.id) == ["2"])
    }

    @Test("an answer without a body counts, and 402 waits")
    func others() async throws {
        server.on("PUT /api/x", Reply(status: 204))
        let queue = WriteQueue(api: client(server.transport()), files: files, clock: clock)
        await queue.personChanged("a")
        #expect(try await queue.deliver(write("1"), within: .seconds(60)) == .sent(id: "1", data: .null))
        server.on("PUT /api/x", .error(402, "subscription_required"))
        try await queue.enqueue(write("2"))
        await queue.flush()
        #expect(queue.pending.count == 1)
        #expect(clock.sleeping == 0)
    }
}

@MainActor @Suite("Preferences")
struct PreferencesStoreTests {
    let files = UserFiles(root: .temporaryFolder())
    let defaults = UserDefaults.temporary()
    let clock = TestClock()
    let server = Server()

    /// A server with a document that knows more than this build.
    final class Document: Sendable {
        let value = OSAllocatedUnfairLock<(prefs: JSONValue, version: Int)>(
            initialState: (["v": 1, "board": ["coordinates": true, "future": "kept"], "sound": ["volume": 40], "later": ["a": 1]], 3))
        func answer() throws -> Reply {
            let (prefs, version) = value.withLock { $0 }
            let all: JSONValue = ["prefs": prefs, "version": .int(Int64(version)), "updatedAt": "2026-12-24T18:00:00.000Z"]
            return .data(String(decoding: try JSONEncoder().encode(all), as: UTF8.self))
        }
        func patch(_ request: URLRequest) throws -> Reply {
            value.withLock {
                $0.prefs = $0.prefs.merging(Server.body(request)["patch"] ?? .null)
                $0.version += 1
            }
            return try answer()
        }
    }
    let document = Document()

    init() {
        server.on("GET /api/me/preferences") { [document] _, _ in try document.answer() }
        server.on("PATCH /api/me/preferences") { [document] request, _ in try document.patch(request) }
    }

    func store(_ transport: StubTransport) -> PreferencesStore {
        PreferencesStore(api: client(transport), files: files, defaults: defaults, clock: clock)
    }
    func patches(_ transport: StubTransport) -> [JSONValue] {
        transport.requests.filter { $0.httpMethod == "PATCH" }.compactMap { Server.body($0)["patch"] }
    }

    @Test("a change shows at once and only its own leaves go up, half a second after the last one")
    func patch() async throws {
        let transport = server.transport()
        let prefs = store(transport)
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        prefs.update { $0.sound.volume = 50 }
        prefs.update { $0.sound.volume = 70 }
        prefs.update { $0.board.legalMoves.toggle() }
        #expect(prefs.value.sound.volume == 70)
        #expect(prefs.sync == .saving)
        #expect(await until { clock.sleeping == 1 })
        #expect(patches(transport).isEmpty)
        clock.advance(by: .milliseconds(500))
        #expect(await until { prefs.sync == .saved })
        #expect(patches(transport) == [["sound": ["volume": 70], "board": ["legalMoves": .bool(prefs.value.board.legalMoves)]]])
        #expect(document.value.withLock { $0.prefs["later"]?["a"]?.intValue } == 1)
        #expect(await until { clock.sleeping == 1 })
        clock.advance(by: .milliseconds(2600))
        #expect(await until { prefs.sync == .idle })
    }

    @Test("back to the old value before it was sent: nothing is lost and nothing wrong is sent")
    func undone() async throws {
        let transport = server.transport()
        let prefs = store(transport)
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        prefs.update { $0.sound.volume = 90 }
        prefs.update { $0.sound.volume = 40 }
        await prefs.flush()
        #expect(patches(transport) == [["sound": ["volume": 40]]], "\(patches(transport))")
        #expect(prefs.value.sound.volume == 40)
    }

    @Test("a choice that is taken back goes up as null, the AI answer as a pair")
    func shapes() async throws {
        let transport = server.transport()
        let prefs = store(transport)
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        prefs.update { $0.play.colorBot = .white }
        await prefs.flush()
        prefs.update { $0.play.colorBot = nil }
        await prefs.flush()
        prefs.update { $0.ai.permission = .allowed }
        await prefs.flush()
        #expect(patches(transport) == [
            ["play": ["colorBot": "white"]], ["play": ["colorBot": nil]], ["ai": ["permission": "allowed", "version": 1]],
        ], "\(patches(transport))")
    }

    @Test("a change made without a connection survives the app and wins over the server's old value")
    func offline() async throws {
        server.on("GET /api/me/preferences", .fails(.notConnectedToInternet))
        server.on("PATCH /api/me/preferences", .fails(.notConnectedToInternet))
        let prefs = store(server.transport())
        await prefs.personChanged("a")
        prefs.update { $0.sound.volume = 10 }
        #expect(await until { clock.sleeping == 1 })
        clock.advance(by: .milliseconds(500))
        for wait in [1, 3, 9] {
            #expect(await until { clock.asked.last == .seconds(wait) && clock.sleeping == 1 })
            clock.advance(by: .seconds(wait))
        }
        #expect(await until { prefs.sync == .failed })

        server.on("GET /api/me/preferences") { [document] _, _ in try document.answer() }
        server.on("PATCH /api/me/preferences") { [document] request, _ in try document.patch(request) }
        let transport = server.transport()
        let restarted = store(transport)
        await restarted.personChanged("a")
        #expect(restarted.value.sound.volume == 10)
        #expect(await until { restarted.sync == .saved })
        #expect(patches(transport) == [["sound": ["volume": 10]]])
        #expect(document.value.withLock { $0.prefs["sound"]?["volume"]?.intValue } == 10)
    }

    @Test("a change that the server will never take is undone")
    func refused() async throws {
        server.on("PATCH /api/me/preferences", .error(400, "validation_failed"))
        let prefs = store(server.transport())
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        prefs.update { $0.sound.volume = 99 }
        await prefs.flush()
        #expect(prefs.value.sound.volume == 40)
        #expect(prefs.sync == .failed)
    }

    @Test("a change during a send goes up after it")
    func during() async throws {
        let gate = TestClock()
        server.on("PATCH /api/me/preferences") { [document] request, number in
            if number == 0 { try await gate.sleep(for: .seconds(1)) }
            return try document.patch(request)
        }
        let transport = server.transport()
        let prefs = store(transport)
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        prefs.update { $0.sound.volume = 1 }
        #expect(await until { clock.sleeping == 1 })
        clock.advance(by: .milliseconds(500))
        #expect(await until { gate.sleeping == 1 })
        prefs.update { $0.sound.volume = 2 }
        gate.advance(by: .seconds(1))
        #expect(await until { prefs.sync == .saved })
        #expect(prefs.value.sound.volume == 2)
        #expect(document.value.withLock { $0.prefs["sound"]?["volume"]?.intValue } == 2)
    }

    @Test("people do not see each other's settings; a new version is fetched only when it is newer")
    func people() async throws {
        let transport = server.transport()
        let prefs = store(transport)
        await prefs.personChanged("a")
        #expect(await until { prefs.value.sound.volume == 40 })
        await prefs.personChanged(nil)
        #expect(prefs.value == Preferences())
        await prefs.personChanged("a")
        #expect(prefs.value.sound.volume == 40)
        func reads() -> Int { transport.lines.count { $0 == "GET /api/me/preferences" } }
        #expect(await until { reads() == 2 })
        await prefs.refresh(ifOlderThan: 3)
        #expect(reads() == 2)
        await prefs.refresh(ifOlderThan: 4)
        #expect(reads() == 3)
        await prefs.forget("a")
        await prefs.personChanged("a")
        #expect(prefs.value == Preferences())
    }

    // MARK: Consent

    func consent(_ transport: StubTransport) -> [JSONValue] {
        transport.requests.filter { $0.httpMethod == "PUT" && $0.url!.path() == "/api/consent" }.map(Server.body)
    }

    @Test("the consent of this device goes to the server with its id, and replay is always off")
    func consent() async throws {
        server.on("PUT /api/consent", .data(#"{"consent":null}"#))
        let transport = server.transport()
        let prefs = store(transport)
        prefs.updateDevice { $0.consent = .init(analytics: true, replay: true, decidedAt: Date(timeIntervalSince1970: 1_798_137_000)) }
        #expect(prefs.device.consent?.replay == false)
        #expect(await until { consent(transport).count == 1 })
        let body = consent(transport)[0]
        #expect(body["analytics"]?.boolValue == true)
        #expect(body["replay"]?.boolValue == false)
        #expect(body["marketing"]?.boolValue == false)
        #expect(body["method"]?.stringValue == "save")
        #expect(body["source"]?.stringValue == "app")
        #expect(body["anonId"]?.stringValue?.wholeMatch(of: /[A-Za-z0-9_-]{16}/) != nil)
        #expect(store(transport).device.consent == prefs.device.consent)

        // Signing in afterwards: the account has none, so this choice becomes the account's.
        server.on("GET /api/consent", .data(#"{"consent":null}"#))
        await prefs.personChanged("a")
        #expect(await until { consent(transport).count == 2 })
        #expect(consent(transport)[1]["anonId"] == body["anonId"])
        await settle()
        #expect(prefs.device.consent?.analytics == true)
    }

    @Test("a stored choice of the account counts on this device, unless this device decided later")
    func accountConsent() async throws {
        server.on("PUT /api/consent", .data(#"{"consent":null}"#))
        server.on("GET /api/consent", .data(#"{"consent":{"v":1,"analytics":false,"replay":false,"marketing":false,"at":"2026-12-20T10:00:00.000Z","source":"web"}}"#))
        let prefs = store(server.transport())
        await prefs.personChanged("a")
        #expect(await until { prefs.device.consent != nil })
        #expect(prefs.device.consent?.analytics == false)
        prefs.updateDevice { $0.consent = .init(analytics: true, replay: false, decidedAt: Date(rcISO: "2026-12-24T10:00:00Z")!) }
        await settle()
        await prefs.personChanged(nil)
        // Another person's choice of an earlier day does not undo it on the way out.
        #expect(prefs.device.consent?.analytics == true)
    }

    @Test("nobody is asked before the account was", arguments: [true, false])
    func knowsConsent(hasAnswer: Bool) async throws {
        let choice = #"{"v":1,"analytics":true,"replay":false,"marketing":false,"at":"2026-12-20T10:00:00.000Z","source":"web"}"#
        server.on("GET /api/consent", hasAnswer ? .data(#"{"consent":\#(choice)}"#) : .fails(.timedOut))
        let prefs = store(server.transport())
        #expect(prefs.knowsConsent)
        await prefs.personChanged("a")
        #expect(!prefs.knowsConsent)
        #expect(await until { prefs.knowsConsent })
        #expect((prefs.device.consent != nil) == hasAnswer)
        // Signed out there is no account to ask.
        await prefs.personChanged(nil)
        #expect(prefs.knowsConsent)
    }
}

@MainActor @Suite("Session")
struct SessionStoreTests {
    /// Writes down what it is told.
    final class Part: PersonBound {
        var log: [String] = []
        func personChanged(_ ref: String?) async { log.append("person \(ref ?? "-")") }
        func finish() async { log.append("finish") }
        func forget(_ ref: String) async { log.append("forget \(ref)") }
    }

    let folder = URL.temporaryFolder()
    let defaults = UserDefaults.temporary()
    let server = Server()
    let part = Part()

    init() throws {
        defaults.set(true, forKey: "rc.installed")
        server.on("GET /api/me", try meAnswer("ref_a"))
    }

    func session(_ auth: StubAuth, _ transport: StubTransport) -> SessionStore {
        SessionStore(api: client(transport, auth: auth, folder: folder), auth: auth, parts: [part], defaults: defaults)
    }

    @Test("launch with a session: me is asked for, and the next launch shows it at once")
    func restores() async throws {
        let first = session(StubAuth(), server.transport())
        #expect(first.state == .restoring)
        first.start()
        #expect(await until { first.me != nil })
        #expect(first.state == .signedIn)
        #expect(first.isMember)
        #expect(part.log == ["person ref_a"])

        server.on("GET /api/me", .fails(.notConnectedToInternet))
        let second = session(StubAuth(), server.transport())
        second.start()
        #expect(await until { second.state == .signedIn })
        #expect(second.me?.user.ref == "ref_a")
        await settle()
        #expect(second.loadError == nil)
    }

    @Test("without anything on the device and without a connection there is an error to show")
    func nothing() async throws {
        server.on("GET /api/me", .fails(.notConnectedToInternet))
        let store = session(StubAuth(), server.transport())
        store.start()
        #expect(await until { store.loadError != nil })
        #expect(store.state == .signedIn)
        #expect(store.me == nil)
        server.on("GET /api/me", try meAnswer("ref_a"))
        try await store.refresh()
        #expect(store.loadError == nil)
        #expect(store.me != nil)
    }

    @Test("signed out at launch")
    func signedOut() async {
        let store = session(StubAuth(user: nil), server.transport())
        store.start()
        #expect(await until { store.state == .signedOut })
    }

    @Test("a session in the keychain of a deleted app does not come back")
    func oldInstall() async {
        defaults.removeObject(forKey: "rc.installed")
        let auth = StubAuth()
        let transport = server.transport()
        let store = session(auth, transport)
        store.start()
        #expect(await until { auth.state.withLock(\.signOuts) == 1 && store.state == .signedOut })
        #expect(transport.requests.isEmpty)
        auth.signIn("user_a")
        #expect(await until { store.me != nil })
    }

    @Test("the sign-in screen waits until the session of a deleted app is ended")
    func oldInstallOnASlowConnection() async {
        defaults.removeObject(forKey: "rc.installed")
        let (auth, dam) = (StubAuth(), Dam())
        auth.state.withLock { $0.holdsSignOut = { await dam.wait() } }
        let store = session(auth, server.transport())
        store.start()
        #expect(await until { dam.waiting == 1 })
        await settle()
        #expect(store.state == .restoring)
        dam.open()
        #expect(await until { store.state == .signedOut })
    }

    @Test("sign-out: last things first, then everything is gone, then the session ends")
    func signOut() async throws {
        let auth = StubAuth()
        let transport = server.transport()
        let store = session(auth, transport)
        store.onSignOut(before: { [part] in part.log.append("push off") }, after: { [part] in part.log.append("socket off") })
        store.start()
        #expect(await until { store.me != nil })
        part.log = []
        await store.signOut()
        #expect(part.log == ["push off", "finish", "person -", "socket off", "forget ref_a"])
        #expect(store.state == .signedOut)
        #expect(store.me == nil)
        #expect(auth.state.withLock(\.signOuts) == 1)
        #expect(await client(transport, auth: StubAuth(), folder: folder).cached(.me()) == nil)

        auth.signIn("user_b")
        server.on("GET /api/me", try meAnswer("ref_b"))
        #expect(await until { store.me?.user.ref == "ref_b" })
        #expect(part.log.last == "person ref_b")
    }

    @Test("a sign-out without a connection stays a sign-out at the next launch")
    func offlineSignOut() async throws {
        let auth = StubAuth()
        let store = session(auth, server.transport())
        store.start()
        #expect(await until { store.me != nil })
        auth.state.withLock { $0.signOutFails = true }
        await store.signOut()
        #expect(store.state == .signedOut)
        #expect(auth.state.withLock(\.user) == "user_a")

        auth.state.withLock { $0.signOutFails = false }
        let next = session(auth, server.transport())
        next.start()
        #expect(await until { next.state == .signedOut && auth.state.withLock(\.user) == nil })
        #expect(next.me == nil)
    }

    @Test("a session that ends by itself keeps the person's unsent work")
    func expires() async throws {
        let auth = StubAuth()
        let store = session(auth, server.transport())
        store.start()
        #expect(await until { store.me != nil })
        part.log = []
        auth.expire()
        #expect(await until { store.state == .signedOut })
        #expect(part.log == ["person -"])
    }

    @Test("a closed account ends the session")
    func closed() async throws {
        server.on("GET /api/me", .json(#"{"error":"Unauthorized"}"#, status: 401))
        let auth = StubAuth()
        let store = session(auth, server.transport())
        store.start()
        #expect(await until { store.state == .signedOut && auth.state.withLock(\.signOuts) == 1 })
        #expect(!part.log.contains("finish"))
    }

    @Test("a 402 anywhere asks for me again")
    func paymentRequired() async throws {
        let auth = StubAuth()
        let transport = server.transport()
        let api = client(transport, auth: auth, folder: folder)
        let store = SessionStore(api: api, auth: auth, parts: [part], defaults: defaults)
        store.start()
        #expect(await until { store.isMember })
        server.on("GET /api/me", try meAnswer("ref_a", member: false))
        server.on("GET /api/home", .error(402, "subscription_required"))
        await #expect(throws: APIError.self) { try await api.send(.home()) }
        #expect(await until { !store.isMember })
        // Known now: the next one does not ask again.
        let count = transport.requests.count
        await #expect(throws: APIError.self) { try await api.send(.home()) }
        await settle()
        #expect(transport.requests.count == count + 1)
    }
}

@MainActor @Suite("The parts together")
struct DataLayerTests {
    /// A socket that says what the test tells it.
    @Observable final class Socket: RealtimeProtocol {
        let status = RealtimeStatus.live
        @ObservationIgnored let all = Broadcast<RealtimeEvent>()
        func hold(_ kind: RealtimeHoldKind) -> RealtimeHold { RealtimeHold(kind: kind) {} }
        func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent> { all.stream() }
        func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue { .null }
        func send(_ name: String, _ payload: JSONValue) {}
        func reconnect() {}
    }

    @Test("starts after it listens, and the socket's events of the person are followed")
    func events() async throws {
        let server = Server()
        server.on("GET /api/me", try meAnswer("ref_a", member: false))
        server.on("GET /api/me/preferences", .data(#"{"prefs":{"sound":{"volume":30}},"version":1}"#))
        server.on("POST /api/train/attempts", .error(402, "subscription_required"))
        let defaults = UserDefaults.temporary()
        defaults.set(true, forKey: "rc.installed")
        let layer = DataLayer(
            config: .placeholder, auth: StubAuth(), transport: server.transport(), cacheFolder: .temporaryFolder(),
            files: UserFiles(root: .temporaryFolder()), defaults: defaults)
        let socket = Socket()
        layer.listen(to: socket)
        layer.start(watchesNetwork: false)
        #expect(await until { layer.session.me != nil && layer.prefs.value.sound.volume == 30 })
        #expect(!layer.session.isMember)

        try await layer.outbox.enqueue(OutboxEntry(id: "1", reviewedAt: Date(), attempt: ["clientAttemptId": "1"]))
        await layer.outbox.flush()
        #expect(layer.outbox.blockedBy != nil)

        server.on("GET /api/me/preferences", .data(#"{"prefs":{"sound":{"volume":31}},"version":2}"#))
        socket.all.send(RealtimeEvent(name: "prefs:updated", payload: ["version": 2]))
        #expect(await until { layer.prefs.value.sound.volume == 31 })

        server.on("GET /api/me", try meAnswer("ref_a"))
        server.on("POST /api/train/attempts", OutboxTests.takesAll)
        socket.all.send(RealtimeEvent(name: "entitlement:changed", payload: [:]))
        #expect(await until { layer.session.isMember && layer.outbox.pendingCount == 0 })
    }
}

@MainActor @Suite("System status")
struct SystemStatusTests {
    @Test("versions are numbers, not letters", arguments: [
        ("1.9.0", "1.10", true), ("1.10", "1.9.0", false), ("1.2", "1.2.0", false), ("1.2.0", "1.2.1", true), ("2", "1.9.9", false), ("0", "0", false),
    ])
    func versions(_ a: String, _ b: String, _ older: Bool) { #expect(SystemStatusStore.isOlder(a, than: b) == older) }

    @Test("the scenarios that close or change the app")
    func scenarios() async throws {
        let normal = try FixtureTransport(scenario: "member-default")
        let status = SystemStatusStore(api: client(normal, auth: StubAuth(user: nil)), version: "1.0.0")
        await status.refresh()
        #expect(status.notice?.closesApp != true)
        #expect(status.updateRequired == nil)

        let old = SystemStatusStore(api: client(try FixtureTransport(scenario: "update-available"), auth: StubAuth(user: nil)), version: "0.0.1")
        await old.refresh()
        #expect(old.updateAvailable != nil)
    }

    @Test("426 and maintenance reach it from any answer, and a closed app asks until it is open")
    func signals() async throws {
        let clock = TestClock()
        let server = Server()
        server.on("GET /api/x", .error(426, "client_upgrade_required", #","details":{"minVersion":"3.0.0"}"#))
        server.on("GET /api/y", .error(503, "maintenance"))
        server.on("GET /api/system/notice") { _, number in
            number == 0
                ? .data(#"{"notice":{"id":"n1","v":1,"mode":"active","message":"Back soon.","affects":["all"],"startsAt":"2026-12-24T18:00:00.000Z","endsAt":"2026-12-24T19:00:00.000Z"},"clients":null}"#)
                : .data(#"{"notice":null}"#)
        }
        let api = client(server.transport(), auth: StubAuth(user: nil))
        let status = SystemStatusStore(api: api, version: "1.0.0", clock: clock)
        status.start(api.signals.stream())
        _ = try? await api.send(APIRequest<JSONValue>(.get, "/api/x", access: .open))
        #expect(await until { status.updateRequired?.minVersion == "3.0.0" })
        _ = try? await api.send(APIRequest<JSONValue>(.get, "/api/y", access: .open))
        #expect(await until { status.notice != nil })
        #expect(status.notice?.closesApp == true)
        #expect(await until { clock.sleeping == 1 })
        clock.advance(by: .seconds(60))
        #expect(await until { status.notice == nil })
    }
}

@MainActor @Suite("Fixture mode")
struct FixtureModeTests {
    @Test("the scenarios start with the right person", arguments: [
        ("member-default", true), ("member", true), ("new-user", false), ("non-member", false), ("nonmember", false), ("lapsed", false), ("heavy-user", true),
        ("empty", true), ("offline", true), ("trial", true),
    ])
    func people(_ scenario: String, _ member: Bool) async throws {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        #expect(data.layer.session.state == .signedIn)
        #expect(data.layer.session.isMember == member)
        #expect(data.layer.session.me?.user.ref == data.transport.person.userRef)
        let home = try? await data.layer.api.value(.home())
        #expect((home != nil) == (member && scenario != "offline"))
        #expect(data.transport.misses.isEmpty)
    }

    @Test("signed out")
    func signedOut() async throws {
        let data = try FixtureData("signed-out")
        await data.started()
        #expect(data.layer.session.state == .signedOut)
        #expect(data.layer.session.me == nil)
    }

    @Test("offline shows what was read before")
    func offline() async throws {
        let data = try FixtureData("offline")
        await data.started()
        #expect(await data.layer.api.cached(.home()) != nil)
        #expect(await data.layer.api.cached(.trainToday()) != nil)
        let error = await #expect(throws: APIError.self) { try await data.layer.api.send(.home()) }
        #expect(error?.isConnectivity == true)
    }

    @Test("a changed setting is echoed, an ETag gives a 304, repeated answers move on, and a missing route is seen")
    func rules() async throws {
        let transport = try FixtureTransport(scenario: "member-default", speed: 1000)
        let api = client(transport, auth: FixtureAuth(transport.person))
        let patched = try await api.value(.patchPreferences(["sound": ["volume": 7]], baseVersion: 1))
        #expect(patched.prefs["sound"]?["volume"]?.intValue == 7)
        #expect(patched.prefs["board"] != nil)
        _ = try? await api.send(APIRequest<JSONValue>(.get, "/api/nowhere", access: .open))
        #expect(transport.misses == ["GET /api/nowhere"])
        #expect(throws: (any Error).self) { try FixtureTransport(scenario: "no-such-scenario") }
    }

    @Test("sign-out in fixture mode ends at the signed-out screen")
    func signsOut() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let ref = try #require(data.transport.person.userRef)
        // A feature's own file, and the folder with the person's name.
        let own = data.layer.files.folder("bot-games", of: ref)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: own.appending(path: "g1.json"))
        await data.layer.session.signOut()
        #expect(data.layer.session.state == .signedOut)
        #expect(!FileManager.default.fileExists(atPath: own.deletingLastPathComponent().path(percentEncoded: false)))
        data.auth.signIn(as: ref)
        #expect(await until { data.layer.session.me != nil })
    }
}
