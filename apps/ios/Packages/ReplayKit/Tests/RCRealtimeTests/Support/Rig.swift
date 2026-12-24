import Foundation
import RCChess
import RCData
import RCTestSupport

@testable import RCRealtime

@MainActor
final class FakeTokens: SocketTokenSource {
    /// Nil: tokens that are good for an hour.
    var answer: SocketTokenAnswer?
    var life: Milliseconds = 3_600_000
    var delay: Milliseconds = 0
    private(set) var fetched = 0
    let time: ManualTime

    init(_ time: ManualTime) { self.time = time }

    func fetch() async -> SocketTokenAnswer {
        fetched += 1
        if delay > 0 { await withCheckedContinuation { done in time.after(delay) { done.resume() } } }
        return answer ?? .token(SocketToken(token: "token-\(fetched)", expiresAt: Double(time.nowMs + life) / 1000))
    }
}

@MainActor
final class FakeNetwork: NetworkPathWatching {
    private var onChange: (NetworkPath) -> Void = { _ in }
    func start(_ onChange: @escaping @MainActor (NetworkPath) -> Void) {
        self.onChange = onChange
        onChange(NetworkPath(isOnline: true, interfaces: ["en0"]))
    }
    func change(_ isOnline: Bool, _ interfaces: [String] = []) { onChange(NetworkPath(isOnline: isOnline, interfaces: interfaces)) }
}

/// The real connection on a scripted server, with a clock moved by hand.
@MainActor
final class Rig {
    let time = ManualTime()
    let server: ScriptedServer
    let tokens: FakeTokens
    let network = FakeNetwork()
    let connection: RealtimeConnection

    init(scripts: [SocketScript] = []) {
        server = ScriptedServer(scripts: scripts, time: time)
        tokens = FakeTokens(time)
        connection = RealtimeConnection(
            url: URL(string: "wss://ws.example.test")!, build: "ios-1.0(1)", tokens: tokens, transport: server, time: time,
            network: network, random: { 0.5 })
    }

    /// Opens the connection for `kind`. Keep the hold.
    func live(_ kind: RealtimeHoldKind = .user) async -> RealtimeHold {
        let hold = connection.hold(kind)
        await settle()
        return hold
    }

    /// The commands the server got, by name.
    func sent(_ name: String) -> [JSONValue] { server.commands.filter { $0.name == name }.map(\.payload) }
}

/// The socket scripts that both apps share.
enum Scripts {
    static let folder = RepoFiles.root.appending(path: "packages/native-fixtures/scenarios")
    static func all() throws -> [SocketScript] { try SocketScript.all(of: "member", in: folder) }
}
