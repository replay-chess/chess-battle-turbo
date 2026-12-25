import Foundation
import os

/// The HTTP client of the app (docs/native/analysis/01).
///
/// Every request carries a fresh token of its own; the token is never stored and never sent to another host. Reads are
/// repeated after a failure of the network or the server, writes never are: a write with an idempotency key may be sent
/// again by its caller, with the same request value.
///
/// A request belongs to the person who was there when it was made. After a sign-out it ends with `.cancelled`.
public final class APIClient: APIClientProtocol {
    /// Something in an answer that concerns the whole app, not only the screen that asked.
    public enum Signal: Sendable {
        /// 401 with a fresh token.
        case unauthorized
        /// 402: what `me` says about the membership is out of date.
        case paymentRequired(APIError)
        /// 426: this version is too old.
        case upgradeRequired(UpdateRequirement)
        /// 503 `maintenance`.
        case maintenance(APIError)
    }

    public let signals = Broadcast<Signal>()

    private let baseURL: URL
    private let clientHeader: String
    private let auth: any AuthProviding
    private let transport: any HTTPTransport
    private let cache: ResponseCache
    private let visits = Visits()
    private let clock: any Clock<Duration>
    private let jitter: @Sendable () -> Double
    private let now: @Sendable () -> Date
    private let serverDateReader = OSAllocatedUnfairLock<(@Sendable (Date, Duration) -> Void)?>(initialState: nil)

    static let defaultTimeout = Duration.seconds(15)
    /// A stream that says nothing for this long, not even a ping, is dead.
    static let streamSilence = Duration.seconds(25)
    /// `in_flight`: how often a write is asked again with its key.
    static let inFlightRepeats = 5

    /// - Parameters:
    ///   - baseURL: "https://www.playchess.tech"
    ///   - clientHeader: `x-rc-client`, "ios/1.2.0 (57)"
    ///   - cacheFolder: a folder that only this client uses
    public init(
        baseURL: URL, clientHeader: String, auth: any AuthProviding, transport: any HTTPTransport = URLSessionTransport(),
        cacheFolder: URL, clock: any Clock<Duration> = ContinuousClock(), jitter: @escaping @Sendable () -> Double = { .random(in: 0.75...1.25) },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.baseURL = baseURL
        self.clientHeader = clientHeader
        self.auth = auth
        self.transport = transport
        self.clock = clock
        self.jitter = jitter
        self.now = now
        cache = ResponseCache(root: cacheFolder, now: now)
    }

    /// `read` gets the `Date` of each answer, which counts whole seconds, and how long the answer took. For the server
    /// clock, before the socket gives it a better one.
    public func onServerDate(_ read: @escaping @Sendable (_ date: Date, _ roundTrip: Duration) -> Void) {
        serverDateReader.withLock { $0 = read }
    }

    // MARK: Values

    public func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        let visit = visits.current
        do {
            return request.method == .get ? try await read(request, visit) : try await write(request, visit)
        } catch {
            let error = APIError(error)
            announce(error)
            throw error
        }
    }

    private func write<Value: Decodable & Sendable>(_ request: APIRequest<Value>, _ visit: Visits.Visit) async throws -> APIResponse<Value> {
        let answer = try await exchange(Call(request, visit))
        let response: APIResponse<Value> = try decode(answer.body, http: answer.http)
        if !request.invalidates.isEmpty { await cache.markStale(request.invalidates) }
        return response
    }

    private func read<Value: Decodable & Sendable>(_ request: APIRequest<Value>, _ visit: Visits.Visit) async throws -> APIResponse<Value> {
        let key = ResponseCache.Key(path: request.path, query: request.query)
        var subject = await person(request, visit)
        var stored = await find(key, request, subject)

        if case .maxAge(let age) = request.cache, let stored, now().timeIntervalSince(stored.confirmedAt) < age.seconds,
            let response: APIResponse<Value> = try? decodeStored(stored.entry, isCached: true)
        {
            return response
        }

        var call = Call(request, visit)
        call.etag = stored?.entry.etag
        call.subject = subject
        var answer: Answer
        do {
            answer = try await exchange(call)
        } catch let change as OtherPerson {
            // The session changed between the two questions. The stored answer belongs to somebody else.
            subject = change.subject
            stored = await find(key, request, subject)
            call.etag = stored?.entry.etag
            call.subject = subject
            answer = try await exchange(call)
        }

        if answer.http.statusCode == 304 {
            if let stored, let scope = scope(request, answer.subject) {
                if var response: APIResponse<Value> = try? decodeStored(stored.entry, isCached: false) {
                    await cache.confirm(key, in: scope)
                    response.serverDate = answer.serverDate
                    response.requestID = answer.requestID
                    return response
                }
                await cache.remove(key, in: scope)
            }
            // The stored answer cannot be read by this build.
            call.etag = nil
            answer = try await exchange(call)
        }

        let response: APIResponse<Value> = try decode(answer.body, http: answer.http)
        if let scope = scope(request, answer.subject) { await store(answer, request, key, scope, visit) }
        return response
    }

    // MARK: Files

    public func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> {
        let visit = visits.current
        do {
            var call = Call(request, visit)
            call.accept = "*/*"
            let answer = try await exchange(call)
            return APIResponse(
                value: answer.body, status: answer.http.statusCode, serverDate: answer.serverDate, requestID: answer.requestID)
        } catch {
            let error = APIError(error)
            announce(error)
            throw error
        }
    }

    public func upload(_ data: Data, to place: AvatarUpload) async throws(APIError) {
        guard let url = URL(string: place.uploadUrl) else { throw APIError(code: .contractMismatch) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        request.httpMethod = place.method
        request.httpBody = data
        request.httpShouldHandleCookies = false
        for (name, value) in place.headers { request.setValue(value, forHTTPHeaderField: name) }
        let status: Int
        do { status = try await transport.send(request).1.statusCode } catch { throw APIError(error) }
        // The storage answers in its own words, not in ours.
        guard (200..<300).contains(status) else { throw APIError(code: .upstreamUnavailable, status: status) }
    }

    // MARK: Streams

    public func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        AsyncThrowingStream { reader in
            let task = Task {
                do {
                    for try await event in try await openEvents(request) { reader.yield(event) }
                    reader.finish()
                } catch {
                    reader.finish(throwing: APIError(error))
                }
            }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    public func openEvents(_ request: APIRequest<ServerSentEvent>) async throws(APIError) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        let visit = visits.current
        do {
            var call = Call(request, visit)
            call.accept = "text/event-stream"
            call.timeout = request.timeout ?? .seconds(90)
            var body: AsyncThrowingStream<Data, any Error>?
            _ = try await exchange(call) { [transport] urlRequest in
                let (stream, http) = try await transport.stream(urlRequest)
                let type = http.value(forHTTPHeaderField: "Content-Type") ?? ""
                if (200..<300).contains(http.statusCode), type.hasPrefix("text/event-stream") {
                    body = stream
                    return (Data(), http)
                }
                var all = Data()
                for try await piece in stream { all.append(piece) }
                if (200..<300).contains(http.statusCode) { throw APIError(code: .contractMismatch, status: http.statusCode) }
                return (all, http)
            }
            guard let body else { throw APIError(code: .contractMismatch) }
            if !request.invalidates.isEmpty { await cache.markStale(request.invalidates) }
            return Self.parse(body, clock: clock) { [visits] in request.access == .open || visits.isCurrent(visit) }
        } catch {
            let error = APIError(error)
            announce(error)
            throw error
        }
    }

    private static func parse(
        _ body: AsyncThrowingStream<Data, any Error>, clock: any Clock<Duration>, isCurrent: @escaping @Sendable () -> Bool
    ) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        AsyncThrowingStream { reader in
            let task = Task {
                let pulse = Pulse()
                do {
                    try await withThrowingTaskGroup(of: Bool.self) { group in
                        group.addTask {
                            var parser = EventStreamParser()
                            for try await piece in body {
                                guard isCurrent() else { throw APIError(code: .cancelled) }
                                pulse.beat()
                                for event in parser.append(piece) { reader.yield(event) }
                            }
                            return true
                        }
                        group.addTask {
                            var seen = -1
                            while pulse.count != seen {
                                seen = pulse.count
                                try await clock.sleep(for: streamSilence)
                            }
                            throw APIError(code: .timeout)
                        }
                        _ = try await group.next()
                        group.cancelAll()
                    }
                    reader.finish()
                } catch {
                    reader.finish(throwing: APIError(error))
                }
            }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: What is on the device

    public func cached<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async -> APIResponse<Value>? {
        guard let scope = scope(request, await person(request, visits.current)),
            let found = await cache.find(ResponseCache.Key(path: request.path, query: request.query), in: scope)
        else { return nil }
        return try? decodeStored(found.entry, isCached: true)
    }

    public func keep<Value: Codable & Sendable>(_ value: Value, as request: APIRequest<Value>) async {
        let visit = visits.current
        guard let scope = scope(request, await person(request, visit)),
            let body = try? JSONEncoder.rc().encode(["data": value])
        else { return }
        await cache.store(
            ResponseCache.Entry(etag: nil, storedAt: now(), body: body), for: ResponseCache.Key(path: request.path, query: request.query),
            in: scope, onDisk: request.keepsCopy, while: { [visits] in scope == .everybody || visits.isCurrent(visit) })
    }

    public func markStale(_ pathPrefixes: [String]) async { await cache.markStale(pathPrefixes) }

    /// The person leaves: from now on nothing that they asked for counts, and no token is sent until `personArrives`.
    func personLeaves() { visits.end() }

    /// Somebody is signed in.
    func personArrives() { visits.begin() }

    /// Forgets every answer that belongs to a person. After `personLeaves`, so that none comes back.
    func forgetPeople() async { await cache.removePeople() }

    /// Whose stored answers this request may use.
    private func person<Value>(_ request: APIRequest<Value>, _ visit: Visits.Visit) async -> String? {
        request.access == .open || !visit.isOpen ? nil : await auth.userID()
    }

    private func scope<Value>(_ request: APIRequest<Value>, _ subject: String?) -> ResponseCache.Scope? {
        switch request.access {
        case .open: .everybody
        case .optional: subject.map(ResponseCache.Scope.person) ?? .everybody
        // Without a name for the person there is no safe place for the answer.
        case .user, .member: subject.map(ResponseCache.Scope.person)
        }
    }

    private func find<Value>(_ key: ResponseCache.Key, _ request: APIRequest<Value>, _ subject: String?) async -> ResponseCache.Found? {
        guard request.cache != .none, request.cache != .reload, let scope = scope(request, subject) else { return nil }
        return await cache.find(key, in: scope)
    }

    private func store<Value>(
        _ answer: Answer, _ request: APIRequest<Value>, _ key: ResponseCache.Key, _ scope: ResponseCache.Scope, _ visit: Visits.Visit
    ) async {
        let etag = answer.http.value(forHTTPHeaderField: "ETag")
        let isPrivate = (answer.http.value(forHTTPHeaderField: "Cache-Control") ?? "").contains("no-store")
        var isTimed = false
        if case .maxAge = request.cache { isTimed = true }
        if !request.keepsCopy {
            guard request.cache != .none else { return }
            // Without an ETag an answer is only useful for its age, or to replace an older one that is.
            if etag == nil, !isTimed, await cache.find(key, in: scope) == nil { return }
        }
        await cache.store(
            ResponseCache.Entry(etag: etag, storedAt: now(), body: answer.body), for: key, in: scope,
            onDisk: request.keepsCopy || !isPrivate, while: { [visits] in scope == .everybody || visits.isCurrent(visit) })
    }

    // MARK: Decoding

    private func decodeStored<Value: Decodable & Sendable>(_ entry: ResponseCache.Entry, isCached: Bool) throws -> APIResponse<Value> {
        let envelope = try JSONDecoder.rc().decode(Envelope<Value>.self, from: entry.body)
        return APIResponse(value: envelope.data, meta: envelope.meta, etag: entry.etag, isCached: isCached, storedAt: entry.storedAt)
    }

    private func decode<Value: Decodable & Sendable>(_ body: Data, http: HTTPURLResponse) throws -> APIResponse<Value> {
        var response: APIResponse<Value>
        if let nothing = NoContent() as? Value {
            response = APIResponse(value: nothing)
        } else {
            do {
                let envelope = try JSONDecoder.rc().decode(Envelope<Value>.self, from: body)
                response = APIResponse(value: envelope.data, meta: envelope.meta)
            } catch {
                ContractLog.dropped(Value.self, error)
                throw APIError(
                    code: .contractMismatch, status: http.statusCode, requestID: http.value(forHTTPHeaderField: "x-request-id"))
            }
        }
        response.status = http.statusCode
        response.etag = http.value(forHTTPHeaderField: "ETag")
        response.serverDate = Answer.date(http)
        response.requestID = http.value(forHTTPHeaderField: "x-request-id")
        return response
    }

    // MARK: The exchange

    /// A request without its `Value`.
    private struct Call {
        var method: HTTPMethod
        var path: String
        var query: [(name: String, value: String)]
        var body: (any Encodable & Sendable)?
        var access: APIAccess
        var idempotencyKey: String?
        var timeout: Duration
        var accept = "application/json"
        var etag: String?
        /// Whose stored answer `etag` belongs to.
        var subject: String?
        let visit: Visits.Visit

        init<Value>(_ request: APIRequest<Value>, _ visit: Visits.Visit) {
            self.visit = visit
            method = request.method
            path = request.path
            query = request.query
            body = request.body
            access = request.access
            idempotencyKey = request.idempotencyKey
            timeout = request.timeout ?? APIClient.defaultTimeout
        }
    }

    private struct Answer {
        var body: Data
        var http: HTTPURLResponse
        /// The person whose token was sent.
        var subject: String?
        var requestID: String? { http.value(forHTTPHeaderField: "x-request-id") }
        var serverDate: Date? { Self.date(http) }

        static func date(_ http: HTTPURLResponse) -> Date? {
            http.value(forHTTPHeaderField: "Date").flatMap(Date.init(httpHeader:))
        }
    }

    /// The token belongs to another person than the stored answer whose ETag would be sent.
    private struct OtherPerson: Error { var subject: String? }

    private typealias Send = (URLRequest) async throws -> (Data, HTTPURLResponse)

    /// Sends a call until it has an answer: 2xx, or 304.
    private func exchange(_ call: Call, send: Send? = nil) async throws -> Answer {
        var retries = 0
        var repeats = 0
        var didRefresh = false
        while true {
            do {
                return try await once(call, freshToken: didRefresh, send: send)
            } catch let error as APIError {
                if error.code == .unauthorized, error.status == 401, !didRefresh, call.access != .open {
                    didRefresh = true
                } else if error.code == .inFlight, call.idempotencyKey != nil, repeats < Self.inFlightRepeats {
                    repeats += 1
                    try await clock.sleep(for: error.retryAfter ?? .seconds(2))
                } else if call.method == .get, retries < Self.retries(for: error) {
                    // A server that names a long wait is not asked again behind the person's back.
                    if let wait = error.retryAfter, wait > .seconds(8) { throw error }
                    try await clock.sleep(for: error.retryAfter ?? .milliseconds(min(1000 * pow(3, Double(retries)), 8000) * jitter()))
                    retries += 1
                } else {
                    throw error
                }
            }
        }
    }

    private static func retries(for error: APIError) -> Int {
        switch error.code {
        case .network, .timeout, .internal, .unavailable: 2
        case .upstreamUnavailable: 1
        default: 0
        }
    }

    private func once(_ call: Call, freshToken: Bool, send: Send?) async throws -> Answer {
        var request = try urlRequest(call)
        var subject: String?
        try check(call)
        if call.access != .open {
            var token: String?
            if call.visit.isOpen {
                do { token = try await auth.token(forceRefresh: freshToken) } catch { throw APIError(error) }
                // While Clerk made it, the person may have left: it could be the next one's.
                try check(call)
            }
            if let token {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                subject = JWT.subject(token) ?? call.subject
            } else if call.access != .optional {
                throw APIError(code: .unauthorized)
            }
            if call.etag != nil, subject != call.subject { throw OtherPerson(subject: subject) }
        }

        let start = ContinuousClock.now
        let (body, http) = try await answer(to: request, send: send)
        // An answer that a cache on the way kept has the date of that day.
        if let read = serverDateReader.withLock({ $0 }), let date = Answer.date(http), http.value(forHTTPHeaderField: "Age") ?? "0" == "0" {
            read(date, ContinuousClock.now - start)
        }
        try check(call)
        guard (200..<300).contains(http.statusCode) || (http.statusCode == 304 && call.etag != nil) else {
            throw APIError(response: http, body: body, now: now())
        }
        return Answer(body: body, http: http, subject: subject)
    }

    /// Ends a request whose person signed out.
    private func check(_ call: Call) throws {
        guard call.access == .open || visits.isCurrent(call.visit) else { throw APIError(code: .cancelled) }
    }

    private func answer(to request: URLRequest, send: Send?) async throws -> (Data, HTTPURLResponse) {
        do {
            return if let send { try await send(request) } else { try await transport.send(request) }
        } catch {
            throw APIError(error)
        }
    }

    private func urlRequest(_ call: Call) throws -> URLRequest {
        guard var parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        parts.percentEncodedPath = call.path
        if !call.query.isEmpty {
            // "+" is a space for the server, so it is encoded too.
            parts.percentEncodedQuery = call.query.map { "\($0.name.pathSegment)=\($0.value.pathSegment)" }.joined(separator: "&")
        }
        guard let url = parts.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: call.timeout.seconds)
        request.httpMethod = call.method.rawValue
        request.httpShouldHandleCookies = false
        request.setValue(call.accept, forHTTPHeaderField: "Accept")
        request.setValue(clientHeader, forHTTPHeaderField: "x-rc-client")
        request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "x-request-id")
        if let etag = call.etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        if let key = call.idempotencyKey { request.setValue(key, forHTTPHeaderField: "Idempotency-Key") }
        if let body = call.body {
            request.httpBody = try JSONEncoder.rc().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func announce(_ error: APIError) {
        switch error.code {
        case .unauthorized where error.status == 401: signals.send(.unauthorized)
        case .subscriptionRequired: signals.send(.paymentRequired(error))
        case .maintenance: signals.send(.maintenance(error))
        case .clientUpgradeRequired:
            signals.send(
                .upgradeRequired(
                    UpdateRequirement(minVersion: error.details?["minVersion"]?.stringValue, storeUrl: error.details?["storeUrl"]?.stringValue)))
        default: break
        }
    }
}

/// `{"data": …, "meta"?: …}`
private struct Envelope<Value: Decodable>: Decodable {
    var data: Value
    var meta: JSONValue?

    private enum CodingKeys: String, CodingKey { case data, meta }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        meta = try? c.decodeIfPresent(JSONValue.self, forKey: .meta)
        if let rows = Value.self as? any RowList.Type, let list = try rows.rows(from: c.superDecoder(forKey: .data)) as? Value {
            data = list
        } else {
            data = try c.decode(Value.self, forKey: .data)
        }
    }
}

/// Counts the pieces of a stream, for the watch on a silent one.
private final class Pulse: Sendable {
    private let state = OSAllocatedUnfairLock(initialState: 0)
    var count: Int { state.withLock { $0 } }
    func beat() { state.withLock { $0 += 1 } }
}

enum JWT {
    /// The `sub` of a token, not verified: it only chooses a folder.
    static func subject(_ token: String) -> String? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload) else { return nil }
        return (try? JSONDecoder().decode(JSONValue.self, from: data))?["sub"]?.stringValue
    }
}

extension Date {
    /// "Thu, 24 Dec 2026 18:30:00 GMT"
    init?(httpHeader text: String) {
        guard let date = try? Date(text, strategy: Self.httpHeader) else { return nil }
        self = date
    }

    private static let httpHeader = Date.ParseStrategy(
        format: """
            \(weekday: .abbreviated), \(day: .twoDigits) \(month: .abbreviated) \(year: .defaultDigits) \
            \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits):\(second: .twoDigits) GMT
            """,
        locale: Locale(identifier: "en_US_POSIX"), timeZone: .gmt)
}

extension Duration {
    var seconds: Double { Double(components.seconds) + Double(components.attoseconds) / 1e18 }
}
