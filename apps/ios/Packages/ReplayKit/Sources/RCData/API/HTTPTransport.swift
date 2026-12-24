import Foundation

/// Moves bytes. The app has two: the network, and the recorded answers of `packages/native-fixtures`.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
    /// Returns when the headers are there. The body arrives in pieces; cancelling the reader closes the connection.
    func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse)
}

/// The network. No cookies, no HTTP cache and no stored credentials: two ETags of the API do not name the person, so a
/// shared HTTP cache could show one person's games to the next (docs/native/analysis/01 §5.4).
public final class URLSessionTransport: HTTPTransport {
    private let session: URLSession

    public init(configuration: URLSessionConfiguration = .ephemeral) {
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.waitsForConnectivity = false
        session = URLSession(configuration: configuration, delegate: Redirects(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }

    public func stream(_ request: URLRequest) async throws -> (AsyncThrowingStream<Data, any Error>, HTTPURLResponse) {
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        let body = AsyncThrowingStream<Data, any Error> { reader in
            let task = Task {
                do {
                    // One piece per line: the coach's answer arrives as lines, and each has to be on screen at once.
                    var line = Data()
                    for try await byte in bytes {
                        line.append(byte)
                        if byte == 0x0A || byte == 0x0D {
                            reader.yield(line)
                            line.removeAll(keepingCapacity: true)
                        }
                    }
                    if !line.isEmpty { reader.yield(line) }
                    reader.finish()
                } catch {
                    reader.finish(throwing: error)
                }
            }
            reader.onTermination = { _ in task.cancel() }
        }
        return (body, http)
    }
}

/// Redirects: inside our own host the token goes along (a renamed player answers 308); to any other host (an invoice, an
/// export) nothing about the person does.
private final class Redirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest: URLRequest
    ) async -> URLRequest? {
        RedirectRule.follow(newRequest, from: response.url, original: task.originalRequest)
    }
}

enum RedirectRule {
    /// Headers for our own server only.
    static let ownHeaders = ["Authorization", "x-rc-client", "x-request-id", "Idempotency-Key", "If-None-Match"]

    /// The request that follows a redirect, or nil when it must not be followed.
    static func follow(_ request: URLRequest, from: URL?, original: URLRequest?) -> URLRequest? {
        guard let target = request.url, let start = original?.url, let from else { return nil }
        // Never from an encrypted address to one that is not.
        if start.scheme == "https", target.scheme != "https" { return nil }
        var next = request
        // The token is only added again while every step stayed on our host.
        let stays = origin(target) == origin(start) && origin(from) == origin(start)
        for header in ownHeaders { next.setValue(stays ? original?.value(forHTTPHeaderField: header) : nil, forHTTPHeaderField: header) }
        return next
    }

    private static func origin(_ url: URL) -> String {
        let port = url.port ?? (url.scheme == "https" ? 443 : 80)
        return "\(url.scheme ?? "")://\(url.host() ?? ""):\(port)".lowercased()
    }
}
