import Foundation
import Testing
import os

@testable import RCData

/// An answer that is still on its way when the person signs out belongs to nobody: it must not make the folder of the old
/// person again, and it must not reach the next person.
@MainActor @Suite("Sign-out while an answer is on its way")
struct SignOutRaceTests {
    /// Holds answers back until the test lets them go.
    final class Dam: Sendable {
        private struct State {
            var isOpen = false
            var waiting: [CheckedContinuation<Void, Never>] = []
        }
        private let state = OSAllocatedUnfairLock(uncheckedState: State())
        var waiting: Int { state.withLockUnchecked { $0.waiting.count } }

        func wait() async {
            await withCheckedContinuation { (next: CheckedContinuation<Void, Never>) in
                let isOpen = state.withLockUnchecked { s in
                    if !s.isOpen { s.waiting.append(next) }
                    return s.isOpen
                }
                if isOpen { next.resume() }
            }
        }

        func open() {
            let all = state.withLockUnchecked { s in
                s.isOpen = true
                defer { s.waiting = [] }
                return s.waiting
            }
            for next in all { next.resume() }
        }
    }

    let server = Server()
    let auth = StubAuth(user: "user_a")
    let cache = URL.temporaryFolder()
    let people = URL.temporaryFolder()
    let defaults = UserDefaults.temporary()
    let transport: StubTransport
    let layer: DataLayer

    nonisolated static let words = #"{"words":"of A"}"#

    init() throws {
        defaults.set(true, forKey: "rc.installed")
        let answers = [Self.token("user_a"): try meAnswer("ref_a"), Self.token("user_b"): try meAnswer("ref_b")]
        server.on("GET /api/me") { request, _ in answers[Self.bearer(request)] ?? .error(401, "unauthorized") }
        server.on("GET /api/me/preferences", .data(#"{"prefs":{"sound":{"volume":30}},"version":1}"#))
        server.on("POST /api/train/attempts", OutboxTests.takesAll)
        transport = server.transport()
        layer = DataLayer(
            config: .placeholder, auth: auth, transport: transport, cacheFolder: cache, files: UserFiles(root: people), defaults: defaults)
    }

    nonisolated static func token(_ user: String) -> String { StubAuth.token(user) }
    nonisolated static func bearer(_ request: URLRequest) -> String {
        String((request.value(forHTTPHeaderField: "Authorization") ?? "").dropFirst("Bearer ".count))
    }

    /// The names of what lies in a folder, at every depth.
    func names(_ folder: URL) -> [String] { (FileManager.default.enumerator(atPath: folder.path(percentEncoded: false))?.allObjects as? [String]) ?? [] }
    func folder(_ user: String) -> String { ResponseCache.Scope.person(user).folder }

    func start() async {
        layer.start(watchesNetwork: false)
        #expect(await until { layer.session.me?.user.ref == "ref_a" && layer.prefs.value.sound.volume == 30 })
    }

    func signIn(_ user: String, _ ref: String) async {
        auth.signIn(user)
        #expect(await until { layer.session.me?.user.ref == ref })
        await settle()
    }

    /// Requests of a path, with the person whose token they carried.
    func senders(_ line: String) -> [String] {
        transport.requests.filter { "\($0.httpMethod!) \($0.url!.path())" == line }.map { JWT.subject(Self.bearer($0)) ?? "-" }
    }

    private var screen: APIRequest<JSONValue> {
        var request = APIRequest<JSONValue>(.get, "/api/x")
        request.keepsCopy = true
        return request
    }

    // MARK: Stored answers

    @Test("an answer held back over a sign-out is not written, not even after the next sign-in", arguments: [false, true])
    func answer(isLate: Bool) async throws {
        await start()
        let dam = Dam()
        server.on("GET /api/x") { _, _ in
            await dam.wait()
            return .data(Self.words, etag: "\"a\"")
        }
        let asked = Task { [layer, screen] in try? await layer.api.value(screen) }
        #expect(await until { dam.waiting == 1 })
        #expect(names(cache).contains { $0.hasPrefix(folder("user_a")) })

        await layer.session.signOut()
        #expect(!names(cache).contains { $0.hasPrefix("u-") })
        if isLate { await signIn("user_b", "ref_b") }
        dam.open()
        let value = await asked.value
        await settle()

        #expect(value == nil, "the answer belongs to nobody")
        #expect(!names(cache).contains { $0.hasPrefix(folder("user_a")) })
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        if !isLate { await signIn("user_b", "ref_b") }
        let stored = await layer.api.cached(screen)
        #expect(stored?.value == nil)
        #expect(!names(cache).contains { $0.hasPrefix("\(folder("user_b"))/_api_x") })
    }

    @Test("a request that is repeated after a sign-out does not go out with the token of the next person")
    func repeats() async throws {
        await start()
        let dam = Dam()
        server.on("POST /api/y") { _, number in
            if number == 0 { await dam.wait() }
            return number == 0 ? .error(401, "unauthorized") : .data("{}")
        }
        let sent = Task { [layer] in try? await layer.api.value(APIRequest<JSONValue>(.post, "/api/y", body: ["of": "a"])) }
        #expect(await until { dam.waiting == 1 })
        await layer.session.signOut()
        await signIn("user_b", "ref_b")
        dam.open()
        #expect(await sent.value == nil)
        await settle()
        #expect(senders("POST /api/y") == ["user_a"])
    }

    @Test("while the session is being ended nobody's token is used and nothing personal is stored")
    func ending() async throws {
        await start()
        auth.state.withLock { $0.signOutFails = true }
        await layer.session.signOut()
        // The session is still there: it could not be ended without a connection.
        #expect(await auth.userID() == "user_a")
        server.on("GET /api/x", .data(Self.words, etag: "\"a\""))
        var refusal: APIError?
        do throws(APIError) { _ = try await layer.api.value(screen) } catch { refusal = error }
        #expect(refusal?.code == .unauthorized)
        let forGuests = APIRequest<JSONValue>(.get, "/api/x", access: .optional)
        #expect(try await layer.api.value(forGuests)["words"] != nil)
        #expect(senders("GET /api/x") == ["-"])
        await layer.api.keep(["words": "of A"], as: screen)
        #expect(!names(cache).contains { $0.hasPrefix("u-") })
    }

    // MARK: What waits on the device

    func entry(_ id: String) -> OutboxEntry { OutboxEntry(id: id, reviewedAt: Date(), attempt: ["clientAttemptId": .string(id)]) }

    @Test("training answers: the reply to the old person's changes nothing for the next", arguments: [200, 400])
    func outbox(status: Int) async throws {
        await start()
        let dam = Dam()
        server.on("POST /api/train/attempts") { request, number in
            guard Self.bearer(request) == Self.token("user_a") else { return .error(503, "unavailable") }
            await dam.wait()
            return status == 200 ? try await OutboxTests.takesAll(request, number) : .error(status, "validation_failed")
        }
        try await layer.outbox.enqueue(entry("same"))
        let sending = Task { [layer] in await layer.outbox.flush() }
        #expect(await until { dam.waiting == 1 })
        // The sign-out waits three seconds for it, and no longer.
        await layer.session.signOut()
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        await signIn("user_b", "ref_b")
        try await layer.outbox.enqueue(entry("same"))
        try await layer.outbox.enqueue(entry("b"))
        dam.open()
        await sending.value
        await settle()
        #expect(layer.outbox.pendingCount == 2)
        #expect(layer.outbox.blockedBy == nil)
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        #expect(names(people).contains("ref_b/attempts.json"))
    }

    @Test("queued writes: the reply to the old person's changes nothing for the next")
    func writes() async throws {
        await start()
        let dam = Dam()
        server.on("POST /api/w") { request, _ in
            guard Self.bearer(request) == Self.token("user_a") else { return .error(503, "unavailable") }
            await dam.wait()
            return .data("{}")
        }
        let write = try QueuedWrite(id: "same", APIRequest<JSONValue>(.post, "/api/w", body: ["n": 1]), at: Date(timeIntervalSince1970: 1))
        try await layer.writes.enqueue(write)
        #expect(await until { dam.waiting == 1 })
        await layer.session.signOut()
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        await signIn("user_b", "ref_b")
        try await layer.writes.enqueue(write)
        dam.open()
        await settle()
        #expect(layer.writes.pending.map(\.id) == ["same"])
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        #expect(names(people).contains("ref_b/writes.json"))
    }

    @Test("settings: neither a change nor an answer of the old person reaches the next")
    func preferences() async throws {
        await start()
        let dam = Dam()
        server.on("PATCH /api/me/preferences") { _, _ in
            await dam.wait()
            return .data(#"{"prefs":{"sound":{"volume":77}},"version":9}"#)
        }
        server.on("GET /api/me/preferences") { request, _ in
            if Self.bearer(request) == Self.token("user_a") {
                await dam.wait()
                return .data(#"{"prefs":{"sound":{"volume":88}},"version":8}"#)
            }
            return .data(#"{"prefs":{"sound":{"volume":55}},"version":1}"#)
        }
        let reading = Task { [layer] in await layer.prefs.refresh() }
        layer.prefs.update { $0.sound.volume = 77 }
        layer.prefs.retrySync()
        #expect(await until { dam.waiting == 2 })
        await layer.session.signOut()
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
        await signIn("user_b", "ref_b")
        #expect(await until { layer.prefs.value.sound.volume == 55 })
        dam.open()
        await reading.value
        await settle()
        #expect(layer.prefs.value.sound.volume == 55)
        #expect(layer.prefs.sync == .idle)
        #expect(senders("PATCH /api/me/preferences") == ["user_a"])
        #expect(!names(people).contains { $0.hasPrefix("ref_a") })
    }

    @Test("an analytics choice that one person made does not become the choice of the next")
    func consent() async throws {
        await start()
        server.on("GET /api/consent", .data(#"{"consent":null}"#))
        // No connection for it: the choice of A stays unsent.
        server.on("PUT /api/consent", .fails(.notConnectedToInternet))
        layer.prefs.updateDevice { $0.consent = .init(analytics: false, replay: false, decidedAt: Date(timeIntervalSince1970: 1_798_137_000)) }
        #expect(await until { senders("PUT /api/consent").count == 1 })
        await layer.session.signOut()
        server.on("PUT /api/consent", .data(#"{"consent":null}"#))
        await signIn("user_b", "ref_b")
        #expect(await until { senders("GET /api/consent").contains("user_b") })
        await settle()
        #expect(!senders("PUT /api/consent").contains("user_b"))
        #expect(!defaults.dictionaryRepresentation().values.contains { "\($0)".contains("ref_a") })
    }

    @Test("the folder of a person who signed out stays away until they are back")
    func folders() async throws {
        await start()
        let files = layer.files
        try Data("x".utf8).write(to: files.folder("bot-games", of: "ref_a").appendingPathExtension("json"))
        await layer.session.signOut()
        // A feature that is a moment late.
        #expect(throws: (any Error).self) { try files.write(["late"], "late", of: "ref_a") }
        _ = files.folder("bot-games", of: "ref_a")
        #expect(names(people).isEmpty)
        await signIn("user_a", "ref_a")
        try files.write(["back"], "back", of: "ref_a")
        #expect(files.read([String].self, "back", of: "ref_a") == ["back"])
    }

    // MARK: The session

    @Test("somebody who signs in while the last session is still being ended is let in")
    func signsInEarly() async throws {
        await start()
        let dam = Dam()
        auth.state.withLock { $0.holdsSignOut = { await dam.wait() } }
        let leaving = Task { [layer] in await layer.session.signOut() }
        #expect(await until { layer.session.state == .signedOut && dam.waiting == 1 })
        auth.state.withLock { $0.holdsSignOut = nil }
        auth.signIn("user_b")
        await settle()
        dam.open()
        await leaving.value
        #expect(await until { layer.session.state == .signedIn && layer.session.me?.user.ref == "ref_b" })
    }
}
