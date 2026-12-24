import Foundation

/// The HTTP client. Every method throws `APIError` and nothing else.
public protocol APIClientProtocol: Sendable {
    /// Sends a request and reads the envelope's `data`.
    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value>
    /// Sends a request whose answer is not an envelope: PGN text, an image.
    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data>
    /// Opens a `text/event-stream`. The stream ends when the server closes it; cancelling the reader closes the connection.
    func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error>
    /// Like `events`, but returns when the server has accepted the request, and throws when it refused.
    func openEvents(_ request: APIRequest<ServerSentEvent>) async throws(APIError) -> AsyncThrowingStream<ServerSentEvent, any Error>

    /// Puts a new picture where `avatarUpload` said. That place is not our server: the token stays here.
    func upload(_ data: Data, to place: AvatarUpload) async throws(APIError)

    /// The last answer to this request that is on the device, for showing something at once or without a connection. It
    /// never asks the server, and it only finds answers of the person who is signed in now. Nil when there is none: only
    /// answers with an ETag and requests with `keepsCopy` are kept.
    ///
    ///     if let stored = await api.cached(.home()) { show(stored.value) }
    ///     do { show(try await api.value(.home())) } catch { … }
    func cached<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async -> APIResponse<Value>?
    /// Stores `value` as the answer to `request`: a session that was just created is then there for its own screen.
    func keep<Value: Codable & Sendable>(_ value: Value, as request: APIRequest<Value>) async
    /// `.maxAge` answers whose path starts with one of these are asked for again the next time.
    func markStale(_ pathPrefixes: [String]) async
}

extension APIClientProtocol {
    public func openEvents(_ request: APIRequest<ServerSentEvent>) async throws(APIError) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        events(request)
    }
    public func upload(_ data: Data, to place: AvatarUpload) async throws(APIError) { throw APIError(code: .unavailable) }
    public func cached<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async -> APIResponse<Value>? { nil }
    public func keep<Value: Codable & Sendable>(_ value: Value, as request: APIRequest<Value>) async {}
    public func markStale(_ pathPrefixes: [String]) async {}
}

extension APIClientProtocol {
    /// Only the value.
    public func value<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> Value {
        try await send(request).value
    }
}

/// Where tokens come from. The Clerk implementation lives in RCFeatureAuth, so RCData does not know Clerk.
public protocol AuthProviding: Sendable {
    /// A fresh session token, or nil when signed out. Ask for one per request; never store it.
    func token(forceRefresh: Bool) async throws -> String?
    /// True while a signed-in session exists. The first element is the restored state at launch.
    func signedInStates() -> AsyncStream<Bool>
    func signOut() async throws
    /// The session's user in Clerk, also without a connection. It only names the folder of this person's cached answers.
    func userID() async -> String?
}

extension AuthProviding {
    public func userID() async -> String? { nil }
}
