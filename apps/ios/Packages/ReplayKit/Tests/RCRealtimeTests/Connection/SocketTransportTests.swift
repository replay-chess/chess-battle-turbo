import CryptoKit
import Foundation
import Network
import RCData
import Testing
import os

@testable import RCRealtime

/// A small WebSocket server inside the test process, down to the bytes: it greets, then writes down what comes.
private final class LoopbackServer: Sendable {
    struct State {
        var connection: NWConnection?
        var bytes = Data()
        var request: String?
        var texts: [String] = []
        var closeCode: Int?
    }
    let state = OSAllocatedUnfairLock(uncheckedState: State())
    private let listener: NWListener
    private let queue = DispatchQueue(label: "loopback")
    private let greeting: String

    init(greeting: String) throws {
        self.greeting = greeting
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    func start() async throws -> URL {
        let port: UInt16 = try await withCheckedThrowingContinuation { done in
            listener.newConnectionHandler = { [weak self] connection in
                guard let self else { return }
                state.withLockUnchecked { $0.connection = connection }
                connection.start(queue: queue)
                read(connection)
            }
            listener.stateUpdateHandler = { [listener] in
                switch $0 {
                case .ready:
                    listener.stateUpdateHandler = nil
                    done.resume(returning: listener.port!.rawValue)
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    done.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        return URL(string: "ws://127.0.0.1:\(port)")!
    }

    private func read(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, isOver, error in
            guard let self else { return }
            if let data { received(data, on: connection) }
            if !isOver, error == nil { read(connection) }
        }
    }

    private func received(_ data: Data, on connection: NWConnection) {
        let answer: Data? = state.withLockUnchecked { s in
            s.bytes.append(data)
            var answer: Data?
            if s.request == nil, let end = s.bytes.range(of: Data("\r\n\r\n".utf8)) {
                let request = String(decoding: s.bytes[..<end.lowerBound], as: UTF8.self)
                s.request = request
                s.bytes = Data(s.bytes[end.upperBound...])
                answer = Self.welcome(request) + Self.frame(greeting)
            }
            while s.request != nil, let (opcode, payload, length) = Self.message(s.bytes) {
                s.bytes = Data(s.bytes.dropFirst(length))
                if opcode == 1 { s.texts.append(String(decoding: payload, as: UTF8.self)) }
                if opcode == 8 { s.closeCode = payload.prefix(2).reduce(0) { $0 << 8 | Int($1) } }
            }
            return answer
        }
        if let answer { connection.send(content: answer, completion: .idempotent) }
    }

    private static func welcome(_ request: String) -> Data {
        let key = request.split(separator: "\r\n").first { $0.lowercased().hasPrefix("sec-websocket-key:") }!.split(separator: " ").last!
        let accept = Data(Insecure.SHA1.hash(data: Data("\(key)258EAFA5-E914-47DA-95CA-C5AB0DC85B11".utf8))).base64EncodedString()
        return Data("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n".utf8)
    }

    private static func frame(_ text: String) -> Data {
        let payload = Data(text.utf8)
        if payload.count < 126 { return Data([0x81, UInt8(payload.count)]) + payload }
        let length = (0..<8).reversed().map { UInt8(truncatingIfNeeded: payload.count >> ($0 * 8)) }
        return Data([0x81, 127]) + length + payload
    }

    /// The first message of a client: masked, and short in this test.
    private static func message(_ bytes: Data) -> (opcode: UInt8, payload: Data, length: Int)? {
        guard bytes.count >= 6 else { return nil }
        let size = Int(bytes[1] & 0x7F)
        guard size < 126, bytes.count >= 6 + size else { return nil }
        let payload = Data((0..<size).map { bytes[6 + $0] ^ bytes[2 + $0 % 4] })
        return (bytes[0] & 0x0F, payload, 6 + size)
    }

    func drop() { state.withLockUnchecked { $0.connection }?.forceCancel() }
    func stop() {
        drop()
        listener.cancel()
    }
}

@Suite("The system's WebSocket")
struct SocketTransportTests {
    @Test("no Origin and no cookies; long texts arrive; what was sent leaves before the goodbye") func roundTrip() async throws {
        let long = String(repeating: "é", count: 150_000)
        let server = try LoopbackServer(greeting: long)
        defer { server.stop() }
        let channel = URLSessionSocketTransport().open(await RealtimeConnection.endpoint(try server.start()))
        #expect(try await channel.receive() == long)
        let request = try #require(server.state.withLockUnchecked { $0.request }).lowercased()
        #expect(request.hasPrefix("get /socket.io/?eio=4&transport=websocket http/1.1"))
        #expect(request.contains("\r\nsec-websocket-key:"))
        #expect(!request.contains("\r\norigin:"))
        #expect(!request.contains("\r\ncookie:"))

        let texts = (0..<50).map { "42\($0)[\"game:leave\",{}]" } + ["41"]
        for text in texts { channel.send(text) }
        channel.close()
        for _ in 0..<300 where server.state.withLockUnchecked({ $0.closeCode == nil }) { try await Task.sleep(for: .milliseconds(10)) }
        #expect(server.state.withLockUnchecked { $0.texts } == texts)
        #expect(server.state.withLockUnchecked { $0.closeCode } == 1000)
        await #expect(throws: (any Error).self) { try await channel.receive() }
    }

    @Test("a broken link and a server that is not there end the reading") func broken() async throws {
        let server = try LoopbackServer(greeting: "0{}")
        let channel = URLSessionSocketTransport().open(try await server.start())
        #expect(try await channel.receive() == "0{}")
        server.drop()
        await #expect(throws: (any Error).self) { try await channel.receive() }
        server.stop()
        let nobody = URLSessionSocketTransport().open(URL(string: "ws://127.0.0.1:9")!)
        await #expect(throws: (any Error).self) { try await nobody.receive() }
    }
}
