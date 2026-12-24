#if DEBUG
import Foundation
import OSLog
import RCChess
import RCData

/// The realtime server of fixture mode and of the tests, inside the process and below the real connection: it speaks the
/// same frames, answers commands and plays the scripts of a scenario.
@MainActor
public final class ScriptedServer: SocketTransport {
    public struct Command: Hashable, Sendable {
        public var name: String
        public var payload: JSONValue
    }

    /// What the server does with the next connections.
    public enum Door: Hashable, Sendable {
        case open
        /// Frame 44 with this message: "unauthorized", "upgrade_required".
        case refuses(String)
        /// The connection fails at once.
        case broken
        /// It connects and then says nothing.
        case mute
    }

    public var door = Door.open
    /// Asked before the scripts. Nil: go on to the scripts.
    public var answer: ((Command) -> JSONValue?)?
    /// Commands that never get an answer.
    public var unanswered: Set<String> = []
    public var bootId = "fixtureBoot1"
    /// The number of the last event for the user.
    public var useq = 40

    /// Every command that arrived, oldest first.
    public private(set) var commands: [Command] = []
    /// The credentials of every connection that was tried.
    public private(set) var credentials: [JSONValue] = []
    /// How many connections the app closed with a goodbye.
    public private(set) var goodbyes = 0
    /// Every address that was opened.
    public private(set) var opened: [URL] = []

    private let time: any RealtimeTime
    private let scripts: [SocketScript]
    /// Only this script may play.
    private let only: String?
    private var channel: ScriptedChannel?
    private var pingTimer: RealtimeTimer?
    private var player: Player?
    private let log = Logger(subsystem: "tech.playchess.replay", category: "fixtures")

    /// Milliseconds since 1970 on this server's clock.
    public var now: Milliseconds { time.nowMs }
    public var isConnected: Bool { channel?.isAccepted == true }

    /// `only`: the name given at launch.
    public init(scripts: [SocketScript] = [], only: String? = nil, time: any RealtimeTime) {
        self.scripts = scripts
        self.only = only
        self.time = time
    }

    // MARK: Told by the app or a test

    /// Sends an event. Events for the user (`forUser`) carry the next number.
    public func emit(_ name: String, _ payload: JSONValue, forUser: Bool = false) {
        var payload = payload
        if forUser {
            useq += 1
            if case .object(var fields) = payload {
                fields["useq"] = .int(Int64(useq))
                payload = .object(fields)
            }
        }
        channel?.deliver(.event(name: name, payload: payload, id: nil))
    }

    /// Ends the connection with frame 41, as after a new sign-in somewhere else or at a restart.
    public func kick() {
        channel?.deliver(.disconnect)
        drop()
    }

    /// The connection breaks.
    public func drop() {
        channel?.fail()
        forget()
    }

    /// Starts a script by its name, as soon as its screen is open.
    public func play(_ name: String) {
        guard let script = scripts.first(where: { $0.name == name }) else { return }
        start(script, first: nil)
    }

    // MARK: SocketTransport

    public nonisolated func open(_ url: URL) -> any SocketChannel {
        MainActor.assumeIsolated {
            opened.append(url)
            let next = ScriptedChannel { [weak self] in self?.received($0, on: $1) }
            if door == .broken {
                next.fail()
            } else {
                next.deliver(.open(pingInterval: 10_000, pingTimeout: 8_000, maxPayload: 16_384))
            }
            return next
        }
    }

    private func received(_ frame: SocketFrame, on sender: ScriptedChannel) {
        switch frame {
        case .connect(let auth):
            credentials.append(auth)
            if case .refuses(let message) = door { return sender.deliver(.refused(message: message, data: nil)) }
            sender.isAccepted = true
            channel = sender
            sender.deliver(.connect(["sid": "scripted"]))
            guard door != .mute else { return }
            ping()
            let hello = (player?.script ?? scripts.first { $0.name == only } ?? scripts.first)?.hello
            sender.deliver(.event(
                name: RealtimeEvent.hello,
                payload: [
                    "bootId": .string(hello?["bootId"]?.stringValue ?? bootId),
                    "useq": .int(Int64(max(useq, hello?["useq"]?.intValue ?? 0))), "serverNow": .int(Int64(now)),
                ], id: nil))
        case .event(let name, let payload, let id):
            let command = Command(name: name, payload: payload)
            commands.append(command)
            respond(to: command) { [weak sender] body in
                if let id { sender?.deliver(.ack(id: id, payload: body)) }
            }
        case .disconnect:
            goodbyes += 1
            if sender === channel { forget() }
        default: break
        }
    }

    private func ping() {
        pingTimer = time.after(10_000) { [weak self] in
            self?.channel?.deliver(.ping(""))
            self?.ping()
        }
    }

    private func forget() {
        channel = nil
        pingTimer?.cancel()
        player?.timer?.cancel()
        player = nil
    }

    // MARK: Scripts

    /// A script that runs.
    private final class Player {
        let script: SocketScript
        /// The step that comes next.
        var next = 0
        /// The command the last `wait` took, and the way to answer it.
        var command = Command(name: "", payload: [:])
        var reply: (JSONValue) -> Void = { _ in }
        var timer: RealtimeTimer?
        init(_ script: SocketScript) { self.script = script }
    }

    private func fits(_ command: Command, _ step: SocketScript.Step) -> Bool {
        guard case .wait(let name, let payload) = step, name == command.name else { return false }
        return (payload.objectValue ?? [:]).allSatisfy { command.payload[$0.key] == $0.value }
    }

    private func respond(to command: Command, _ reply: @escaping (JSONValue) -> Void) {
        if unanswered.contains(command.name) { return }
        if let body = answer?(command) { return reply(body) }
        if let player, player.next < player.script.steps.count, fits(command, player.script.steps[player.next].step) {
            player.command = command
            player.reply = reply
            player.next += 1
            return advance(player)
        }
        let starters = scripts.filter { only == nil ? $0.start == .command : $0.name == only }
        if let script = starters.first(where: { $0.steps.first.map { fits(command, $0.step) } ?? false }) {
            return start(script, first: (command, reply))
        }
        if let body = (player?.script ?? scripts.first)?.always[command.name] {
            return reply(SocketScript.filled(body, from: command.payload, now: now, shift: 0))
        }
        log.error("No fixture: socket \(command.name, privacy: .public) \(String(describing: command.payload), privacy: .public)")
        reply(["ok": false, "code": "internal", "message": "Not in the script"])
    }

    private func start(_ script: SocketScript, first: (command: Command, reply: (JSONValue) -> Void)?) {
        player?.timer?.cancel()
        let next = Player(script)
        player = next
        if let first {
            next.command = first.command
            next.reply = first.reply
            next.next = 1
        }
        advance(next)
    }

    /// Plans the next step, until one waits for the app.
    private func advance(_ p: Player) {
        guard p.next < p.script.steps.count else { return }
        let planned = p.script.steps[p.next]
        if case .wait = planned.step { return }
        p.timer = time.after(planned.afterMs) { [weak self, weak p] in
            guard let self, let p, p === self.player else { return }
            p.next += 1
            let shift = self.now - (SocketScript.plannedStart + planned.t)
            let fill = { SocketScript.filled($0, from: p.command.payload, now: self.now, shift: shift) }
            switch planned.step {
            case .ack(let body): p.reply(fill(body))
            case .emit(let event, let payload):
                if let n = payload["useq"]?.intValue { self.useq = max(self.useq, n) }
                self.channel?.deliver(.event(name: event, payload: fill(payload), id: nil))
            case .wait: break
            }
            self.advance(p)
        }
    }
}

/// The app's end of a connection to `ScriptedServer`.
@MainActor
final class ScriptedChannel: SocketChannel {
    var isAccepted = false
    private let toServer: (SocketFrame, ScriptedChannel) -> Void
    private var inbox: [String] = []
    private var reader: CheckedContinuation<String, any Error>?
    private var isClosed = false

    init(toServer: @escaping (SocketFrame, ScriptedChannel) -> Void) { self.toServer = toServer }

    func deliver(_ frame: SocketFrame) {
        guard !isClosed else { return }
        if let reader {
            self.reader = nil
            reader.resume(returning: frame.text)
        } else {
            inbox.append(frame.text)
        }
    }

    func fail() {
        isClosed = true
        reader?.resume(throwing: SocketClosed())
        reader = nil
    }

    nonisolated func send(_ text: String) {
        MainActor.assumeIsolated {
            guard !isClosed, let frame = SocketFrame(text) else { return }
            toServer(frame, self)
        }
    }

    nonisolated(nonsending) func receive() async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            MainActor.assumeIsolated {
                if !inbox.isEmpty {
                    continuation.resume(returning: inbox.removeFirst())
                } else if isClosed {
                    continuation.resume(throwing: SocketClosed())
                } else {
                    reader = continuation
                }
            }
        }
    }

    nonisolated func close() { MainActor.assumeIsolated { fail() } }
}
#endif
