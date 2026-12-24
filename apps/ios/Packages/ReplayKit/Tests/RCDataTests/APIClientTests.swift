import Foundation
import Testing
import os

@testable import RCData

@Suite("API client")
struct APIClientTests {
    struct Thing: Codable, Hashable, Sendable { var n: Int }

    func get(_ cache: APICachePolicy = .revalidate, access: APIAccess = .user, keepsCopy: Bool = false) -> APIRequest<Thing> {
        APIRequest(.get, "/api/thing", access: access, cache: cache, keepsCopy: keepsCopy)
    }

    // MARK: The request

    @Test("a request carries the token, the client header and nothing of a browser")
    func headers() async throws {
        let server = StubTransport(replies: [.data(#"{"n":1}"#)])
        let request = APIRequest<Thing>(.post, "/api/thing", query: [("q", "a+b c&d=é"), ("tc", "5+3")], body: ["x": 1], idempotencyKey: "key-1", cache: .none)
        _ = try await client(server).send(request)
        let sent = try #require(server.requests.first)
        #expect(sent.url?.absoluteString == "https://api.example/api/thing?q=a%2Bb%20c%26d%3D%C3%A9&tc=5%2B3")
        #expect(sent.httpMethod == "POST")
        #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer \(StubAuth.token("user_a"))")
        #expect(sent.value(forHTTPHeaderField: "x-rc-client") == "ios/1.2.0 (57)")
        #expect(sent.value(forHTTPHeaderField: "Idempotency-Key") == "key-1")
        #expect(sent.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(sent.value(forHTTPHeaderField: "Accept") == "application/json")
        #expect(sent.value(forHTTPHeaderField: "x-request-id")?.wholeMatch(of: /[A-Za-z0-9._:-]{8,128}/) != nil)
        for header in ["Origin", "Referer", "Cookie", "Sec-Fetch-Site"] { #expect(sent.value(forHTTPHeaderField: header) == nil) }
        #expect(sent.httpShouldHandleCookies == false)
        #expect(sent.timeoutInterval == 15)
        #expect(String(decoding: try #require(sent.httpBody), as: UTF8.self) == #"{"x":1}"#)
    }

    @Test("a public endpoint gets no token, an optional one gets it when there is one")
    func access() async throws {
        let server = StubTransport(replies: [.data(#"{"n":1}"#)])
        _ = try await client(server).send(get(access: .open))
        _ = try await client(server, auth: StubAuth(user: nil)).send(get(access: .optional))
        _ = try await client(server).send(get(access: .optional))
        #expect(server.requests.map { $0.value(forHTTPHeaderField: "Authorization") != nil } == [false, false, true])
    }

    @Test("signed out, a personal request is not even sent")
    func signedOut() async {
        let server = StubTransport(replies: [.data(#"{"n":1}"#)])
        let error = await #expect(throws: APIError.self) { try await client(server, auth: StubAuth(user: nil)).send(get()) }
        #expect(error?.code == .unauthorized)
        #expect(error?.status == nil)
        #expect(server.requests.isEmpty)
    }

    @Test("a fresh token for every request, a forced one after a 401, and only once")
    func unauthorized() async throws {
        let auth = StubAuth(tokens: [StubAuth.token("user_a", "old"), StubAuth.token("user_a", "new")])
        let server = StubTransport(replies: [.json(#"{"error":"Unauthorized"}"#, status: 401), .data(#"{"n":1}"#)])
        #expect(try await client(server, auth: auth).value(get()).n == 1)
        #expect(auth.state.withLock(\.asked) == [false, true])
        #expect(server.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer \(StubAuth.token("user_a", "new"))")

        let closed = StubTransport(replies: [.error(401, "unauthorized")])
        let api = client(closed)
        let signals = api.signals.stream()
        await #expect(throws: APIError.self) { try await api.send(get()) }
        #expect(closed.requests.count == 2)
        var next = signals.makeAsyncIterator()
        guard case .unauthorized? = await next.next() else { return #expect(Bool(false), "no signal") }
    }

    // MARK: Repeating

    @Test("reads are repeated after a failure of the network or the server", arguments: [
        (StubTransport.Reply.fails(.networkConnectionLost), 3), (.fails(.timedOut), 3), (.error(500, "internal"), 3), (.error(503, "unavailable"), 3),
        (.error(502, "upstream_unavailable"), 2), (.fails(.notConnectedToInternet), 1), (.error(404, "not_found"), 1),
        (.error(429, "rate_limited", #","retryAfterSec":2"#), 1), (.error(503, "maintenance"), 1), (.error(402, "subscription_required"), 1),
    ])
    func retries(_ reply: StubTransport.Reply, _ times: Int) async {
        let clock = TestClock(runsByItself: true)
        let server = StubTransport(replies: [reply])
        await #expect(throws: APIError.self) { try await client(server, clock: clock).send(get()) }
        #expect(server.requests.count == times)
        #expect(clock.asked == Array([.seconds(1), .seconds(3)].prefix(times - 1)))
    }

    @Test("the server's own wait wins over ours, unless it is long")
    func retryAfter() async throws {
        let clock = TestClock(runsByItself: true)
        let server = StubTransport(replies: [.error(503, "unavailable", #","retryAfterSec":2"#), .data(#"{"n":1}"#)])
        _ = try await client(server, clock: clock).send(get())
        #expect(clock.asked == [.seconds(2)])

        let slow = StubTransport(replies: [.error(503, "unavailable", #","retryAfterSec":60"#)])
        let error = await #expect(throws: APIError.self) { try await client(slow).send(get()) }
        #expect(slow.requests.count == 1)
        #expect(error?.retryAfter == .seconds(60))
    }

    @Test("a write is never repeated, only asked again while its key is in flight")
    func writes() async throws {
        let broken = StubTransport(replies: [.fails(.networkConnectionLost)])
        let write = APIRequest<Thing>(.post, "/api/thing", body: EmptyBody(), idempotencyKey: "key-1", cache: .none)
        await #expect(throws: APIError.self) { try await client(broken).send(write) }
        #expect(broken.requests.count == 1)

        let clock = TestClock(runsByItself: true)
        let busy = StubTransport(replies: [.error(409, "in_flight", #","retryAfterSec":2"#), .error(409, "in_flight"), .data(#"{"n":1}"#)])
        #expect(try await client(busy, clock: clock).value(write).n == 1)
        #expect(clock.asked == [.seconds(2), .seconds(2)])
        #expect(Set(busy.requests.map { $0.value(forHTTPHeaderField: "Idempotency-Key") }) == ["key-1"])

        let never = StubTransport(replies: [.error(409, "in_flight")])
        await #expect(throws: APIError.self) { try await client(never).send(write) }
        #expect(never.requests.count == 6)
    }

    // MARK: Errors

    @Test("every way in which the server says no", arguments: [
        (400, #"{"error":{"code":"validation_failed","message":"Bad","fields":{"a.b":"Too long"},"requestId":"r"}}"#, APIErrorCode.validationFailed),
        (409, #"{"error":{"code":"conflict","message":"m","details":{"reason":"already_started"},"requestId":"r"}}"#, .conflict),
        (418, #"{"error":{"code":"teapot","message":"m","requestId":"r"}}"#, APIErrorCode(rawValue: "teapot")),
        (401, #"{"error":"Unauthorized"}"#, .unauthorized), (400, #"{"success":false,"error":"Bad"}"#, .validationFailed),
        (402, #"{"error":"Pay","code":"subscription_required","reason":"trial_used"}"#, .subscriptionRequired),
        (404, "<html>Not found</html>", .notFound), (500, "", .internal), (502, "<html>", .upstreamUnavailable), (503, "", .unavailable),
        (504, "", .unavailable), (422, "", .internal), (429, "", .rateLimited),
    ])
    func errors(_ status: Int, _ body: String, _ code: APIErrorCode) throws {
        let http = try #require(HTTPURLResponse(url: URL(string: "https://a.example")!, statusCode: status, httpVersion: nil, headerFields: ["Retry-After": "7", "x-request-id": "h"]))
        let error = APIError(response: http, body: Data(body.utf8))
        #expect(error.code == code)
        #expect(error.status == status)
        #expect(error.retryAfter == .seconds(7))
        #expect(error.requestID == (body.contains("requestId") ? "r" : "h"))
        if body.contains("fields") { #expect(error.fields == ["a.b": "Too long"]) }
        if body.contains("already_started") { #expect(error.reason == "already_started") }
        if body.contains("trial_used") { #expect(error.paywallReason == .trialUsed) }
    }

    @Test("Retry-After as a date")
    func retryDate() throws {
        let http = try #require(HTTPURLResponse(url: URL(string: "https://a.example")!, statusCode: 503, httpVersion: nil, headerFields: ["Retry-After": "Thu, 24 Dec 2026 18:30:30 GMT"]))
        #expect(APIError(response: http, body: Data(), now: Date(timeIntervalSince1970: 1_798_137_000)).retryAfter == .seconds(30))
    }

    @Test("an answer of another shape is an error of its own, and signals reach the app")
    func signals() async throws {
        let odd = client(StubTransport(replies: [.data(#"{"m":1}"#)]))
        #expect(await #expect(throws: APIError.self) { try await odd.send(get()) }?.code == .contractMismatch)

        let old = client(StubTransport(replies: [.error(426, "client_upgrade_required", #","details":{"minVersion":"2.0.0","storeUrl":"https://s.example"}"#)]))
        let signals = old.signals.stream()
        await #expect(throws: APIError.self) { try await old.send(get()) }
        var next = signals.makeAsyncIterator()
        guard case .upgradeRequired(let requirement)? = await next.next() else { return #expect(Bool(false), "no signal") }
        #expect(requirement == UpdateRequirement(minVersion: "2.0.0", storeUrl: "https://s.example"))
    }

    @Test("rows that cannot be read are left out of a list; 204 has no value")
    func lists() async throws {
        let server = StubTransport(replies: [
            .json(#"{"data":[{"n":1},{"m":2},{"n":3}],"meta":{"nextCursor":"c2","total":9}}"#), Reply(status: 204),
        ])
        let api = client(server)
        let page = try await api.send(APIRequest<[Thing]>(.get, "/api/things", cache: .none))
        #expect(page.value.map(\.n) == [1, 3])
        #expect(page.nextCursor == "c2")
        #expect(page.total == 9)
        _ = try await api.send(APIRequest<NoContent>(.delete, "/api/thing", cache: .none))
    }
    typealias Reply = StubTransport.Reply

    @Test("text and files come as they are")
    func files() async throws {
        let server = StubTransport(replies: [Reply(headers: ["Content-Type": "application/x-chess-pgn"], body: Data("1. e4".utf8))])
        #expect(try await client(server).data(APIRequest<Data>(.get, "/api/games/c1/pgn", cache: .none)).value == Data("1. e4".utf8))
        #expect(server.requests[0].value(forHTTPHeaderField: "Accept") == "*/*")
    }

    @Test("a picture goes to the storage without the token")
    func upload() async throws {
        let server = StubTransport(replies: [Reply(status: 200)])
        let place = AvatarUpload(
            uploadUrl: "https://storage.example/k?sig=1", method: "PUT", headers: ["content-type": "image/webp"], key: "k", publicUrl: "u", expiresAt: Date())
        try await client(server).upload(Data([1, 2]), to: place)
        let sent = server.requests[0]
        #expect(sent.httpMethod == "PUT")
        #expect(sent.allHTTPHeaderFields == ["Content-Type": "image/webp"] || sent.allHTTPHeaderFields == ["content-type": "image/webp"])
    }

    @Test("the server's clock is read from each answer")
    func serverDate() async throws {
        let seen = OSAllocatedUnfairLock<[Date]>(initialState: [])
        let api = client(StubTransport(replies: [.data(#"{"n":1}"#, ["Date": "Thu, 24 Dec 2026 18:30:00 GMT"])]))
        api.onServerDate { date, _ in seen.withLock { $0.append(date) } }
        let answer = try await api.send(get())
        #expect(seen.withLock { $0 } == [Date(timeIntervalSince1970: 1_798_137_000)])
        #expect(answer.serverDate == Date(timeIntervalSince1970: 1_798_137_000))
    }

    // MARK: Cache

    @Test("a 304 is answered from the device")
    func revalidates() async throws {
        let server = StubTransport { request, _ in
            request.value(forHTTPHeaderField: "If-None-Match") == "\"7\"" ? Reply(status: 304) : .data(#"{"n":7}"#, etag: "\"7\"")
        }
        let api = client(server)
        #expect(try await api.value(get()).n == 7)
        let second = try await api.send(get())
        #expect(second.value.n == 7)
        #expect(!second.isCached)
        #expect(server.requests.count == 2)
        #expect(server.requests[1].value(forHTTPHeaderField: "If-None-Match") == "\"7\"")
        // Asked for in any case.
        _ = try await api.send(get(.reload))
        #expect(server.requests[2].value(forHTTPHeaderField: "If-None-Match") == nil)
    }

    @Test("a stored answer that this build cannot read is asked for again")
    func unreadableCopy() async throws {
        struct Other: Codable, Sendable { var m: Int }
        let server = StubTransport { request, _ in
            request.value(forHTTPHeaderField: "If-None-Match") != nil ? Reply(status: 304) : .data(#"{"n":7,"m":8}"#, etag: "\"7\"")
        }
        let folder = URL.temporaryFolder()
        let old = StubTransport(replies: [.data(#"{"m":1}"#, etag: "\"7\"")])
        _ = try await client(old, folder: folder).send(APIRequest<Other>(.get, "/api/thing"))
        #expect(try await client(server, folder: folder).value(get()).n == 7)
        #expect(server.requests.count == 2)
    }

    @Test("maxAge asks again when it is old, after a write, and when asked to")
    func ages() async throws {
        let now = OSAllocatedUnfairLock(initialState: Date(timeIntervalSince1970: 1_798_137_000))
        let server = StubTransport { _, number in .data(#"{"n":\#(number)}"#) }
        let api = client(server, now: { now.withLock { $0 } })
        let request = get(.maxAge(.seconds(60)))
        #expect(try await api.value(request).n == 0)
        let again = try await api.send(request)
        #expect(again.value.n == 0)
        #expect(again.isCached)
        now.withLock { $0 += 61 }
        #expect(try await api.value(request).n == 1)
        _ = try await api.send(APIRequest<NoContent>(.post, "/api/other", cache: .none, invalidates: ["/api/th"]))
        #expect(try await api.value(request).n == 3)
        #expect(try await api.value(request.reloading()).n == 4)
        #expect(try await api.value(request).n == 4)
    }

    @Test("one person's answers are never shown to the next, and their ETag is never sent")
    func people() async throws {
        let auth = StubAuth()
        let server = StubTransport(replies: [.data(#"{"n":1}"#, etag: "\"3\"")])
        let api = client(server, auth: auth)
        _ = try await api.send(get(keepsCopy: true))
        #expect(await api.cached(get())?.value.n == 1)

        auth.signIn("user_b")
        #expect(await api.cached(get()) == nil)
        _ = try await api.send(get(keepsCopy: true))
        #expect(server.requests[1].value(forHTTPHeaderField: "If-None-Match") == nil)

        // The token already belongs to B while the app still thinks of A.
        auth.state.withLock {
            $0.user = "user_a"
            $0.tokens = [StubAuth.token("user_c")]
        }
        _ = try await api.send(get(keepsCopy: true))
        #expect(server.requests[2].value(forHTTPHeaderField: "If-None-Match") == nil)
        #expect(server.requests[2].value(forHTTPHeaderField: "Authorization") == "Bearer \(StubAuth.token("user_c"))")

        await api.forgetPeople()
        #expect(await api.cached(get()) == nil)
    }

    @Test("a copy stays on the disk only when it may")
    func privacy() async throws {
        let folder = URL.temporaryFolder()
        let server = StubTransport(replies: [.data(#"{"n":1}"#, ["Cache-Control": "private, no-store"])])
        _ = try await client(server, folder: folder).send(get(.maxAge(.seconds(60))))
        #expect(await client(server, folder: folder).cached(get()) == nil)
        _ = try await client(server, folder: folder).send(get(.none, keepsCopy: true))
        #expect(await client(server, folder: folder).cached(get())?.value.n == 1)
    }

    @Test("a value can be kept as the answer to another request")
    func keeps() async throws {
        let api = client(StubTransport(replies: [.fails(.notConnectedToInternet)]))
        await api.keep(Thing(n: 5), as: get(keepsCopy: true))
        #expect(await api.cached(get())?.value.n == 5)
    }

    // MARK: Redirects

    @Test("the token follows inside our host and never leaves it")
    func redirects() throws {
        var original = URLRequest(url: URL(string: "https://api.example/api/players/old")!)
        original.setValue("Bearer t", forHTTPHeaderField: "Authorization")
        original.setValue("ios/1", forHTTPHeaderField: "x-rc-client")
        func follow(_ to: String, from: String = "https://api.example/api/players/old") -> URLRequest? {
            var next = URLRequest(url: URL(string: to)!)
            next.setValue("Bearer t", forHTTPHeaderField: "Authorization")
            return RedirectRule.follow(next, from: URL(string: from), original: original)
        }
        #expect(follow("https://api.example/api/players/new")?.value(forHTTPHeaderField: "Authorization") == "Bearer t")
        #expect(follow("https://api.example/api/players/new")?.value(forHTTPHeaderField: "x-rc-client") == "ios/1")
        for other in ["https://storage.example/x", "https://api.example.evil.example/x", "https://api.example:8443/x"] {
            let next = try #require(follow(other))
            #expect(next.value(forHTTPHeaderField: "Authorization") == nil)
            #expect(next.value(forHTTPHeaderField: "x-rc-client") == nil)
        }
        #expect(follow("http://api.example/x") == nil)
        #expect(follow("https://api.example/x", from: "https://storage.example/x")?.value(forHTTPHeaderField: "Authorization") == nil)
    }
}
