import Foundation
import RCChess
import RCData

/// One connection to the realtime server, from opening to closing. It answers pings, matches answers to commands and
/// notices a dead link. It never reconnects: `RealtimeConnection` makes a new one.
@MainActor
final class SocketSession {
    enum Ending: Equatable {
        /// The server refused the connection (frame 44).
        case refused(message: String)
        /// The server ended it (frame 41).
        case kicked
        /// The link broke, never opened, or went silent.
        case lost
    }

    private enum Stage { case opening, connected, over }

    /// Set before `start()`.
    var onConnected: () -> Void = {}
    var onEvent: (RealtimeEvent) -> Void = { _ in }
    /// Runs before the open commands fail, so that they see the new state.
    var onEnd: (Ending) -> Void = { _ in }

    private let channel: any SocketChannel
    private let auth: JSONValue
    private let time: any RealtimeTime
    private var stage = Stage.opening
    private var reader: Task<Void, Never>?
    private var openTimer: RealtimeTimer?
    private var silenceTimer: RealtimeTimer?
    private var silenceLimit: Milliseconds = 18_000
    private var maxPayload = 16_384
    private var heardAt: Milliseconds
    private var nextID = 0
    private var waiting: [Int: (timer: RealtimeTimer, done: (Result<Ack, RealtimeError>) -> Void)] = [:]

    var isConnected: Bool { stage == .connected }

    init(channel: any SocketChannel, auth: JSONValue, time: any RealtimeTime, openTimeout: Milliseconds = 10_000) {
        self.channel = channel
        self.auth = auth
        self.time = time
        heardAt = time.nowMs
        openTimer = time.after(openTimeout) { [weak self] in self?.end(.lost) }
    }

    func start() {
        let channel = channel
        reader = Task { [weak self] in
            while !Task.isCancelled {
                guard let text = try? await channel.receive() else {
                    self?.end(.lost)
                    return
                }
                self?.handle(text)
            }
        }
    }

    /// No ping from the server for longer than it promised: the link is dead although nothing said so yet.
    var isSilent: Bool { time.nowMs - heardAt > silenceLimit }

    private func handle(_ text: String) {
        guard stage != .over, let frame = SocketFrame(text) else { return }
        switch frame {
        case .open(let interval, let timeout, let max):
            silenceLimit = interval + timeout
            maxPayload = max
            heard()
            channel.send(SocketFrame.connect(auth).text)
        case .ping(let s):
            heard()
            channel.send(SocketFrame.pong(s).text)
        case .connect:
            guard stage == .opening else { return }
            stage = .connected
            openTimer?.cancel()
            onConnected()
        case .event(let name, let payload, _): onEvent(RealtimeEvent(name: name, payload: payload))
        case .ack(let id, let payload):
            guard let command = waiting.removeValue(forKey: id) else { return }
            command.timer.cancel()
            command.done(.success(Ack(payload)))
        case .refused(let message, _): end(.refused(message: message))
        case .disconnect: end(.kicked)
        case .close: end(.lost)
        case .pong: break
        }
    }

    private func heard() {
        heardAt = time.nowMs
        silenceTimer?.cancel()
        silenceTimer = time.after(silenceLimit) { [weak self] in self?.end(.lost) }
    }

    /// Sends a command. `done` runs exactly once.
    func command(
        _ name: String, _ payload: JSONValue, timeout: Milliseconds, done: @escaping (Result<Ack, RealtimeError>) -> Void
    ) {
        guard stage == .connected else { return done(.failure(.notConnected)) }
        let id = nextID
        let text = SocketFrame.event(name: name, payload: payload, id: id).text
        guard text.utf8.count <= maxPayload else {
            // The server would close the socket for it.
            return done(.failure(RealtimeError(code: "payload_too_large")))
        }
        nextID += 1
        let timer = time.after(timeout) { [weak self] in
            self?.waiting.removeValue(forKey: id)?.done(.failure(.timedOut))
        }
        waiting[id] = (timer, done)
        channel.send(text)
    }

    /// Sends a command nobody waits for. It still asks for an answer, like the web client: the server's handlers expect it.
    func send(_ name: String, _ payload: JSONValue) {
        guard stage == .connected else { return }
        channel.send(SocketFrame.event(name: name, payload: payload, id: nextID).text)
        nextID += 1
    }

    /// Ends the session from this side, without `onEnd`.
    func close() {
        guard stage != .over else { return }
        if stage == .connected { channel.send(SocketFrame.disconnect.text) }
        for command in shutDown() { command.done(.failure(.timedOut)) }
    }

    private func end(_ ending: Ending) {
        guard stage != .over else { return }
        let open = shutDown()
        onEnd(ending)
        // The commands were sent, so the server may have done them.
        for command in open { command.done(.failure(.timedOut)) }
    }

    /// Stops everything and returns the commands that still wait.
    private func shutDown() -> [(timer: RealtimeTimer, done: (Result<Ack, RealtimeError>) -> Void)] {
        stage = .over
        openTimer?.cancel()
        silenceTimer?.cancel()
        reader?.cancel()
        channel.close()
        let open = waiting.sorted { $0.key < $1.key }.map(\.value)
        waiting = [:]
        for command in open { command.timer.cancel() }
        return open
    }
}
