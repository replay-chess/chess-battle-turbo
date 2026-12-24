#if DEBUG
import Foundation
import RCChess
import RCData

/// The time of fixture mode: it is 2026-12-24T18:30:00Z when the app starts, and then it runs.
public struct FixtureTime: RealtimeTime {
    private let system = SystemTime()
    private let shift: Milliseconds

    public init() { shift = SocketScript.plannedStart - system.nowMs }
    public var nowMs: Milliseconds { system.nowMs + shift }

    @MainActor @discardableResult
    public func after(_ delay: Milliseconds, _ action: @escaping @MainActor () -> Void) -> RealtimeTimer {
        system.after(delay, action)
    }
}

private struct FixtureTokens: SocketTokenSource {
    func fetch() async -> SocketTokenAnswer {
        .token(SocketToken(token: "fixture", expiresAt: Double(SocketScript.plannedStart / 1000 + 86_400)))
    }
}

/// No network, for the scenario "offline".
@MainActor
private final class NoNetwork: NetworkPathWatching {
    func start(_ onChange: @escaping @MainActor (NetworkPath) -> Void) { onChange(NetworkPath(isOnline: false)) }
}

extension RealtimeConnection {
    /// The realtime server of fixture mode: the real connection above the scripts of a scenario
    /// (packages/native-fixtures/README.md §6). Opening a screen starts its story. With the launch argument
    /// `-RCSocket <name>` only that one may play. An unknown scenario has no scripts.
    public static func fixtures(_ scenario: String, arguments: [String] = ProcessInfo.processInfo.arguments) -> RealtimeConnection {
        let isOffline = scenario == "offline"
        let only = arguments.firstIndex(of: "-RCSocket").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
        let scripts = (try? SocketScript.all(of: isOffline ? "member-default" : scenario, in: FixtureTransport.folder)) ?? []
        let time = FixtureTime()
        let server = ScriptedServer(scripts: scripts, only: only, time: time)
        if isOffline { server.door = .broken }
        let connection = RealtimeConnection(
            url: AppConfig.placeholder.socketURL, build: "ios-fixtures", tokens: FixtureTokens(), transport: server, time: time,
            network: isOffline ? NoNetwork() : nil)
        // A story that no command starts begins when its screen listens for the first event.
        if let story = scripts.first(where: { $0.name == only && $0.start == .name }), case .emit(let first, _)? = story.steps.first?.step {
            connection.onListen = { names in if names.contains(first) { server.play(story.name) } }
        }
        return connection
    }
}
#endif
