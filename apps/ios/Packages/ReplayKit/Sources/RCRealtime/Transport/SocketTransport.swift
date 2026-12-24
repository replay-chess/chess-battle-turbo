import Foundation

/// Opens WebSockets. The app uses `URLSessionSocketTransport`; tests and fixture mode put a scripted server here.
public protocol SocketTransport: Sendable {
    func open(_ url: URL) -> any SocketChannel
}

/// One WebSocket with text messages.
public protocol SocketChannel: Sendable {
    /// Messages leave in the order of the calls. A failure shows up in `receive()`.
    func send(_ text: String)
    /// The next message. Throws when the socket is closed. One reader at a time.
    nonisolated(nonsending) func receive() async throws -> String
    func close()
}

public struct SocketClosed: Error, Sendable {
    public init() {}
}

/// WebSockets of the system. No cookies and no `Origin` header: the server refuses an origin it does not know.
public struct URLSessionSocketTransport: SocketTransport {
    private let session: URLSession

    public init() {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.urlCredentialStorage = nil
        c.urlCache = nil
        c.waitsForConnectivity = false
        c.timeoutIntervalForRequest = 30
        session = URLSession(configuration: c)
    }

    public func open(_ url: URL) -> any SocketChannel {
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 4 << 20
        task.resume()
        return Channel(task: task)
    }

    private struct Channel: SocketChannel {
        let task: URLSessionWebSocketTask

        func send(_ text: String) { task.send(.string(text)) { _ in } }

        nonisolated(nonsending) func receive() async throws -> String {
            while true {
                // The protocol has no binary messages.
                if case .string(let text) = try await task.receive() { return text }
            }
        }

        func close() { task.cancel(with: .normalClosure, reason: nil) }
    }
}
