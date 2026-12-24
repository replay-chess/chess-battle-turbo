import Foundation
import RCChess
import RCData
import Testing

@testable import RCRealtime

/// The session tokens of two test members.
private let liveTokens: (String, String)? = {
    let env = ProcessInfo.processInfo.environment
    guard let a = env["RC_LIVE_SESSION_A"], let b = env["RC_LIVE_SESSION_B"], !a.isEmpty, !b.isEmpty else { return nil }
    return (a, b)
}()

/// The client against the real dev server. It only runs with the session tokens of two test members, which
/// `Tests/Vectors/realtime/live-check.mjs` hands over in the environment. It makes no games.
@MainActor
@Suite("The dev server", .enabled(if: liveTokens != nil), .serialized)
struct LiveServerTests {
    private struct Session: AuthProviding {
        let jwt: String
        func token(forceRefresh: Bool) async throws -> String? { jwt }
        func signedInStates() -> AsyncStream<Bool> { AsyncStream { $0.yield(true) } }
        func signOut() async throws {}
    }

    private func client(_ jwt: String) -> (api: APIClient, connection: RealtimeConnection) {
        let env = ProcessInfo.processInfo.environment
        let api = APIClient(
            baseURL: URL(string: env["RC_LIVE_API"]!)!, clientHeader: "ios/1.0.0 (1)", auth: Session(jwt: jwt),
            cacheFolder: .temporaryDirectory.appending(path: "rc-live-\(UUID().uuidString)"))
        let connection = RealtimeConnection(
            url: URL(string: env["RC_LIVE_SOCKET"]!)!, build: "ios-1.0.0(1)", tokens: APISocketTokenSource(api: api), network: SystemNetworkPath())
        return (api, connection)
    }

    private func until(_ what: String, seconds: Double = 15, _ condition: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(seconds)
        while !condition(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(20)) }
        try #require(condition(), "\(what)")
    }

    @Test("welcome, clock, presence of another member, the queue, and a clean goodbye") func whole() async throws {
        let tokens = try #require(liveTokens)
        let (api, a) = client(tokens.0)
        let (otherAPI, b) = client(tokens.1)
        let start = ContinuousClock.now
        func log(_ text: String) { print("live \((ContinuousClock.now - start).milliseconds) ms: \(text)") }

        // The welcome.
        var hello: JSONValue?
        let ear = a.on([RealtimeEvent.hello]) { hello = $0.payload }
        let hold = a.hold(.user)
        try await until("connected") { a.status == .live }
        log("live")
        try await until("hello") { hello != nil }
        #expect(hello?["bootId"]?.stringValue?.isEmpty == false)
        #expect(hello?["useq"]?.intValue != nil)
        log("session:hello with fields \((hello?.objectValue ?? [:]).keys.sorted())")

        // The clock.
        a.pingClock()
        try await Task.sleep(for: .seconds(1))
        log("server clock minus this clock: \(Int(a.serverClock.offset)) ms")
        #expect(abs(a.serverClock.offset) < 60_000)

        // Presence: the other member comes online while we watch. The ticket comes from the API, whose player routes
        // answer 404 while the server's flag `account-v3` is off. Without one the server answers, and tells nothing.
        let other = try await otherAPI.value(.me())
        let ref = other.user.ref
        log("flags that are off: \(other.flags.filter { !$0.value }.keys.sorted())")
        var ticket: String?
        if let username = try? await otherAPI.value(.myProfile()).username {
            ticket = try await api.value(.playerRelation(username)).presenceTicket
        }
        log("presence ticket: \(ticket == nil ? "none" : "yes")")
        let watch = PresenceWatch(of: ref, ticket: ticket ?? "", realtime: a) { nil }
        if ticket == nil {
            let targets: JSONValue = ["targets": [["userRef": .string(ref), "ticket": "none"]]]
            #expect(try await a.command("presence:watch", targets) == .ok(["ok": true, "states": []]))
            #expect(try await a.command("presence:unwatch", ["userRefs": [.string(ref)]]) == .ok(["ok": true]))
            log("presence:watch and presence:unwatch answered")
        } else {
            watch.attach()
            try await until("the watch answer") { watch.presence != nil }
            log("presence:watch answered: online \(watch.presence!.online)")
            let otherHold = b.hold(.user)
            try await until("the other member is live") { b.status == .live }
            try await until("presence:state online") { watch.presence?.online == true }
            log("the other member is online")
            otherHold.release()
            try await until("the other member left") { b.status == .idle }
        }

        // Answers, positive and negative.
        #expect(try await a.liveGames().count <= 20)
        let missing = try await a.command("tournament:watch", ["slug": "no-such-arena-for-this-test"])
        if case .refused(let e) = missing { #expect(e.code == .notFound) } else { Issue.record("an arena that does not exist was found") }
        #expect(await a.refreshToken())
        log("live:list, a refusal and session:refresh_token answered")

        // The queue: in and out again.
        let queue = QueueController(QueueRequest(tc: .m30i0, position: .start), realtime: a) { nil }
        var outcomes: [QueueController.Outcome] = []
        queue.onOutcome = { outcomes.append($0) }
        queue.start()
        try await until("searching") { queue.model.state != .initializing }
        #expect(queue.model.state == .searching, "\(String(describing: queue.model.failure))")
        log("queue:join answered: pool \(queue.model.joined?.ticket.pool.rawValue ?? "-"), \(queue.model.joined?.answerTime ?? -1) ms")
        queue.cancel()
        try await until("cancelled") { !outcomes.isEmpty }
        #expect(outcomes == [.cancelled])
        queue.stop()

        // The goodbye.
        watch.detach()
        ear.cancel()
        hold.release()
        try await until("closed") { a.status == .idle }
        log("closed")
        try await Task.sleep(for: .milliseconds(300))
    }
}
