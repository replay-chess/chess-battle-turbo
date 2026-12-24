import Foundation

public enum HTTPMethod: String, Sendable {
    case get = "GET"
    case post = "POST"
    case put = "PUT"
    case patch = "PATCH"
    case delete = "DELETE"
}

/// Who may call an endpoint (docs/native/analysis/01 §7). It decides whether a token is attached and how 401 and 402 are
/// treated; the server always decides for itself.
public enum APIAccess: Sendable, Hashable {
    /// Public: no token is sent.
    case open
    /// Public, but the answer changes when signed in: a token is sent when there is one.
    case optional
    case user
    case member
}

public enum APICachePolicy: Sendable, Hashable {
    /// Revalidate with the stored ETag; a 304 answers from the cache.
    case revalidate
    /// Answer from the cache at once when the entry is younger than this, else revalidate.
    case maxAge(Duration)
    /// Skip the cache for reading, still store the answer.
    case reload
    /// Never store.
    case none
}

/// One call to `/api/…`. `Value` is the type of the envelope's `data`.
///
/// Endpoint factories live next to their models: `extension APIRequest where Value == Me { static func me() -> Self }`.
public struct APIRequest<Value: Sendable>: Sendable {
    public var method: HTTPMethod
    /// "/api/me"
    public var path: String
    /// In order; values are percent-encoded by the client.
    public var query: [(name: String, value: String)]
    public var body: (any Encodable & Sendable)?
    public var access: APIAccess
    /// Sent as `Idempotency-Key`. Create one per user action and keep it for that action's retries.
    public var idempotencyKey: String?
    public var cache: APICachePolicy
    /// Nil = the client's default.
    public var timeout: Duration?
    /// Also keep the last answer on disk for showing it without a connection (`APIClientProtocol.cached`), even when the
    /// server says `no-store`. Per person, gone after sign-out.
    public var keepsCopy: Bool
    /// Path prefixes whose cached answers are out of date after this request succeeded, so that `.maxAge` asks again.
    public var invalidates: [String]

    public init(
        _ method: HTTPMethod = .get, _ path: String, query: [(name: String, value: String)] = [],
        body: (any Encodable & Sendable)? = nil, access: APIAccess = .user, idempotencyKey: String? = nil,
        cache: APICachePolicy = .revalidate, timeout: Duration? = nil, keepsCopy: Bool = false, invalidates: [String] = []
    ) {
        self.method = method
        self.path = path
        self.query = query
        self.body = body
        self.access = access
        self.idempotencyKey = idempotencyKey
        self.cache = cache
        self.timeout = timeout
        self.keepsCopy = keepsCopy
        self.invalidates = invalidates
    }

    /// The same request, but the server is asked in any case: pull to refresh, or after a change.
    public func reloading() -> Self {
        var copy = self
        copy.cache = .revalidate
        return copy
    }
}

/// `{}`, for a POST that needs a body without a value.
public struct EmptyBody: Codable, Hashable, Sendable {
    public init() {}
}

public struct APIResponse<Value: Sendable>: Sendable {
    public var value: Value
    /// The envelope's `meta` (cursors, counts, `replayed`), read with `JSONValue.decode`.
    public var meta: JSONValue?
    public var status: Int
    public var etag: String?
    /// True when the answer came from the device's cache and the server was not asked.
    public var isCached: Bool
    /// When the server sent a cached answer.
    public var storedAt: Date?
    /// The server's `Date` header, for the server clock.
    public var serverDate: Date?
    public var requestID: String?

    public init(
        value: Value, meta: JSONValue? = nil, status: Int = 200, etag: String? = nil, isCached: Bool = false,
        storedAt: Date? = nil, serverDate: Date? = nil, requestID: String? = nil
    ) {
        self.value = value
        self.meta = meta
        self.status = status
        self.etag = etag
        self.isCached = isCached
        self.storedAt = storedAt
        self.serverDate = serverDate
        self.requestID = requestID
    }
}

/// The value of an endpoint that answers without a body (204).
public struct NoContent: Codable, Hashable, Sendable {
    public init() {}
}

/// One event of a `text/event-stream` answer (the coach).
public struct ServerSentEvent: Hashable, Sendable {
    public var event: String
    public var data: String
    public var id: String?

    public init(event: String, data: String, id: String? = nil) {
        self.event = event
        self.data = data
        self.id = id
    }
}
