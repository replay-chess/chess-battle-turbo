import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureLearn

/// Answers written in the test, by path. A path without one is a 404.
final class StubAPI: APIClientProtocol, @unchecked Sendable {
    struct Answer {
        var json: String
        var meta: String?
        var error: APIError?

        init(json: String, meta: String? = nil, error: APIError? = nil) {
            self.json = json
            self.meta = meta
            self.error = error
        }
    }

    private(set) var asked: [String] = []
    var answer: (String) -> Answer = { _ in Answer(json: "null", error: APIError(code: .notFound, status: 404)) }
    /// Runs before an answer: a slow server.
    var wait: (String) async -> Void = { _ in }

    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        let query = request.query.map { "\($0.name)=\($0.value)" }.joined(separator: "&")
        let path = request.path + (query.isEmpty ? "" : "?" + query)
        asked.append(path)
        await wait(path)
        let answer = answer(path)
        if let error = answer.error { throw error }
        do {
            let value: Value = try decoded(answer.json)
            let meta: JSONValue? = try answer.meta.map { try decoded($0) }
            return APIResponse(value: value, meta: meta)
        } catch {
            throw APIError(code: .contractMismatch, message: "\(error)")
        }
    }

    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { throw APIError(code: .unavailable) }
    func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        AsyncThrowingStream { $0.finish() }
    }
}

/// Lets the main actor work until `isTrue`, at most ten seconds.
@MainActor
func eventually(_ source: SourceLocation = #_sourceLocation, _ isTrue: () -> Bool) async {
    for _ in 0..<2000 where !isTrue() { try? await Task.sleep(for: .milliseconds(5)) }
    #expect(isTrue(), sourceLocation: source)
}

/// A value of the server's, written in the test.
func decoded<Value: Decodable>(_ json: String) throws -> Value {
    try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)).decode(Value.self)
}
