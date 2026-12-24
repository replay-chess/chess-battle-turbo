import Foundation
import RCData

/// The key to the realtime server. It lives in memory only and is never logged.
public struct SocketToken: Decodable, Sendable, Hashable, CustomStringConvertible, CustomDebugStringConvertible {
    var token: String
    /// Unix seconds.
    var expiresAt: Double

    public init(token: String, expiresAt: Double) {
        self.token = token
        self.expiresAt = expiresAt
    }

    public var description: String { "SocketToken(expiresAt: \(expiresAt))" }
    public var debugDescription: String { description }
}

public enum SocketTokenAnswer: Sendable {
    case token(SocketToken)
    /// The server does not accept the session (401). Asking again helps when the session is being renewed.
    case refused
    /// No answer, or the server cannot give one now.
    case unavailable
}

public protocol SocketTokenSource: Sendable {
    func fetch() async -> SocketTokenAnswer
}

/// `GET /api/socket-token` (docs/native/analysis/03 §2.2).
public struct APISocketTokenSource: SocketTokenSource {
    private let api: any APIClientProtocol
    public init(api: any APIClientProtocol) { self.api = api }

    public func fetch() async -> SocketTokenAnswer {
        do {
            return .token(try await api.value(APIRequest<SocketToken>(.get, "/api/socket-token", cache: .none, timeout: .seconds(10))))
        } catch {
            return error.code == .unauthorized || error.status == 401 ? .refused : .unavailable
        }
    }
}
