#if DEBUG
import Foundation
import os

/// The recorded answers of `packages/native-fixtures`, in place of the network. The rules are in that package's README.
public final class FixtureTransport: HTTPTransport {
    public struct Unknown: Error, CustomStringConvertible {
        public let description: String
    }

    /// `session` of a scenario: who uses the app when it starts.
    public struct Person: Decodable, Sendable {
        public var signedIn: Bool
        public var userRef: String?
        public var planSkipped: Bool?
    }

    public let person: Person
    /// "Now" of every answer.
    public let now: Date
    /// Requests without an answer, as "GET /api/…". A test fails when there is one.
    public var misses: [String] { state.withLock { $0.misses } }
    /// Every request, as "GET /api/home".
    public var requests: [String] { state.withLock { $0.requests } }

    /// No connection from now on, or a connection again.
    public func setOffline(_ isOffline: Bool) { state.withLock { $0.isOffline = isOffline } }

    /// The folder `scenarios`: inside a debug app, else in the repository this was built from (tests, previews).
    public static let folder: URL = {
        if let bundled = Bundle.main.url(forResource: "scenarios", withExtension: nil) { return bundled }
        var url = URL(filePath: #filePath)  // apps/ios/Packages/ReplayKit/Sources/RCData/Debug/FixtureTransport.swift
        for _ in 0..<8 { url.deleteLastPathComponent() }
        return url.appending(path: "packages/native-fixtures/scenarios", directoryHint: .isDirectory)
    }()

    private struct Index: Decodable {
        struct Route: Decodable {
            var method: String
            var path: String
            var query: [String: String]?
            var body: [String: JSONValue]?
            var file: String
            var then: [String]?
            var echo: [Echo]?
            var kind: String?
        }
        struct Echo: Decodable {
            var op: String
            var from: String
            var into: String
            var copy: [String]?
        }
        var extends: String?
        var now: Date
        var session: Person
        var routes: [Route]
    }

    private struct Answer: Decodable {
        struct Event: Decodable {
            var afterMs: Int
            var id: String?
            var event: String
            var data: JSONValue
        }
        var status: Int
        var headers: [String: String]?
        var body: JSONValue?
        var events: [Event]?
        var end: String?
    }

    private struct State {
        var isOffline = false
        var counts: [String: Int] = [:]
        var requests: [String] = []
        var misses: [String] = []
    }

    private let folder: URL
    private let chain: [(name: String, index: Index)]
    private let speed: Double
    private let state = OSAllocatedUnfairLock(initialState: State())
    private let log = Logger(subsystem: "tech.playchess.app", category: "fixtures")

    /// `speed` divides the waits inside a coach stream.
    public init(scenario: String, folder: URL = FixtureTransport.folder, speed: Double = 1) throws {
        struct Names: Decodable { var aliases: [String: String] }
        self.folder = folder
        self.speed = speed
        let names = try JSONDecoder().decode(Names.self, from: Data(contentsOf: folder.appending(path: "index.json")))
        var chain: [(String, Index)] = []
        var next: String? = names.aliases[scenario] ?? scenario
        while let name = next, chain.count < 4 {
            let file = folder.appending(path: name).appending(path: "index.json")
            guard let data = try? Data(contentsOf: file) else { throw Unknown(description: "No scenario \"\(name)\" in \(folder.path())") }
            let index = try JSONDecoder.rc().decode(Index.self, from: data)
            chain.append((name, index))
            next = index.extends
        }
        self.chain = chain
        person = chain[0].1.session
        now = chain[0].1.now
    }

    // MARK: HTTPTransport

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let answer = try find(request)
        if let etag = answer.headers?.first(where: { $0.key.lowercased() == "etag" })?.value, request.value(forHTTPHeaderField: "If-None-Match") == etag {
            return (Data(), response(304, answer.headers, request))
        }
        return (Self.data(answer.body), response(answer.status, answer.headers, request))
    }

    public func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse) {
        let answer = try find(request)
        let http = response(answer.status, answer.headers, request)
        let speed = speed
        let body = AsyncThrowingStream<Data, any Error> { reader in
            let task = Task {
                guard let events = answer.events else {
                    reader.yield(Self.data(answer.body))
                    return reader.finish()
                }
                for event in events {
                    guard (try? await Task.sleep(for: .milliseconds(Double(event.afterMs) / speed))) != nil else { return }
                    let id = event.id.map { "id: \($0)\n" } ?? ""
                    let line = String(decoding: Self.data(event.data), as: UTF8.self)
                    reader.yield(Data("\(id)event: \(event.event)\ndata: \(line)\n\n".utf8))
                }
                reader.finish(throwing: answer.end == "cut" ? URLError(.networkConnectionLost) : nil)
            }
            reader.onTermination = { _ in task.cancel() }
        }
        return (body, http)
    }

    // MARK: Matching

    private func find(_ request: URLRequest) throws -> Answer {
        let method = (request.httpMethod ?? "GET").uppercased()
        guard let url = request.url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        let segments = Self.segments(parts.percentEncodedPath)
        let query = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
        let body = request.httpBody.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }
        let name = "\(method) /\(segments.joined(separator: "/"))"
        let isOffline = state.withLock {
            $0.requests.append(name)
            return $0.isOffline
        }
        if isOffline { throw URLError(.notConnectedToInternet) }

        for (scenario, index) in chain {
            for (number, route) in index.routes.enumerated() where route.method == method && Self.matches(route, segments, query, body) {
                let files = [route.file] + (route.then ?? [])
                let turn = state.withLock { s in
                    defer { s.counts["\(scenario)#\(number)", default: 0] += 1 }
                    return s.counts["\(scenario)#\(number)", default: 0]
                }
                let file = folder.appending(path: scenario).appending(path: files[min(turn, files.count - 1)])
                var answer = try JSONDecoder().decode(Answer.self, from: Data(contentsOf: file))
                if let body { for echo in route.echo ?? [] { answer.body = answer.body.map { Self.echo(echo, body, $0) } } }
                return answer
            }
        }
        state.withLock { $0.misses.append(name) }
        log.error("No fixture: \(name, privacy: .public)")
        return Answer(
            status: 404, body: ["error": ["code": "not_found", "message": "Not found.", "requestId": "fixture"]])
    }

    private static func segments(_ path: String) -> [String] {
        path.split(separator: "/", omittingEmptySubsequences: true).map { $0.removingPercentEncoding ?? String($0) }
    }

    private static func matches(_ route: Index.Route, _ segments: [String], _ query: [String: String], _ body: JSONValue?) -> Bool {
        let pattern = Self.segments(route.path)
        guard pattern.count == segments.count else { return false }
        for (p, s) in zip(pattern, segments) where p != s && !(p.hasPrefix("{") && p.hasSuffix("}")) { return false }
        for (name, value) in route.query ?? [:] {
            guard let given = query[name], value == "*" ? !given.isEmpty : given == value else { return false }
        }
        for (name, value) in route.body ?? [:] where body?[name] != value { return false }
        return true
    }

    // MARK: Echo

    private static func echo(_ echo: Index.Echo, _ request: JSONValue, _ answer: JSONValue) -> JSONValue {
        let from = echo.from.isEmpty ? request : value(at: echo.from.split(separator: ".")[...], in: request)
        guard let from else { return answer }
        return change(at: echo.into.split(separator: ".")[...], in: answer) { old in
            if echo.op == "each", let items = from.arrayValue, let rows = old.arrayValue, !rows.isEmpty {
                return .array(
                    items.enumerated().map { k, item in
                        var row = rows[min(k, rows.count - 1)].objectValue ?? [:]
                        for field in echo.copy ?? [] { row[field] = item[field] }
                        return .object(row)
                    })
            }
            return old.merging(from)
        }
    }

    private static func value(at path: ArraySlice<Substring>, in value: JSONValue) -> JSONValue? {
        path.isEmpty ? value : value[String(path.first!)].flatMap { Self.value(at: path.dropFirst(), in: $0) }
    }

    private static func change(at path: ArraySlice<Substring>, in value: JSONValue, _ edit: (JSONValue) -> JSONValue) -> JSONValue {
        guard let key = path.first else { return edit(value) }
        guard case .object(var object) = value else { return value }
        object[String(key)] = change(at: path.dropFirst(), in: object[String(key)] ?? .object([:]), edit)
        return .object(object)
    }

    // MARK: Answers

    /// Text stays text, null is empty, everything else is JSON.
    private static func data(_ body: JSONValue?) -> Data {
        switch body {
        case nil, .null?: Data()
        case .string(let text)?: Data(text.utf8)
        case let value?: (try? JSONEncoder().encode(value)) ?? Data()
        }
    }

    private func response(_ status: Int, _ headers: [String: String]?, _ request: URLRequest) -> HTTPURLResponse {
        HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    }
}

/// The session of a scenario.
public final class FixtureAuth: AuthProviding {
    private let user: OSAllocatedUnfairLock<String?>
    private let changes = Broadcast<Bool>()

    public init(_ person: FixtureTransport.Person) { user = OSAllocatedUnfairLock(initialState: person.signedIn ? person.userRef : nil) }

    public func token(forceRefresh: Bool) async throws -> String? { await userID().map { _ in "fixture" } }
    public func userID() async -> String? { user.withLock { $0 } }

    public func signedInStates() -> AsyncStream<Bool> {
        let later = changes.stream()
        return AsyncStream { reader in
            reader.yield(user.withLock { $0 != nil })
            let task = Task { for await state in later { reader.yield(state) } }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    public func signOut() async throws {
        user.withLock { $0 = nil }
        changes.send(false)
    }

    /// The person of the scenario comes back: for the sign-in screens of fixture mode.
    public func signIn(as userRef: String) {
        user.withLock { $0 = userRef }
        changes.send(true)
    }
}
#endif
