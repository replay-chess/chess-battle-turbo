#if DEBUG
import Foundation
import Observation
import RCData
import RCRealtime

/// `-RCShell <name>` in fixture mode: moments that no recorded answer can make.
enum DebugMoment: String {
    /// The session ends by itself, a second after the start.
    case ended
    /// Offline at the start, and back online after ten seconds.
    case reconnects
    /// The person says no to the system's question about notifications.
    case pushDenied
    /// Planned work closes the server for somebody whose data is on this device, and the same when it takes too long.
    case closed, closedLate
    /// `/api/me` fails and nothing is on this device: a broken server, and too many requests.
    case broken, limited
    /// A friend challenges the person, a second after the start.
    case challenged

    static let current: DebugMoment? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let i = arguments.firstIndex(of: "-RCShell"), arguments.indices.contains(i + 1) else { return nil }
        return DebugMoment(rawValue: arguments[i + 1])
    }()

    /// The stores that stand in for the ones of the scenario.
    @MainActor var system: (any SystemStatusProtocol)? {
        guard self == .closed || self == .closedLate, let config = try? AppConfig(info: Bundle.main.infoDictionary ?? [:]),
            let data = try? FixtureData("maintenance", config: config)
        else { return nil }
        Task { await data.layer.system.refresh() }
        return data.layer.system
    }

    @MainActor var session: (any SessionStoreProtocol)? {
        switch self {
        case .broken: UnansweredSession(APIError(code: .internal, status: 500, requestID: "req_7f3ac1d29b"))
        case .limited: UnansweredSession(APIError(code: .rateLimited, status: 429, retryAfter: .seconds(12)))
        default: nil
        }
    }

    @MainActor static func endSession(of data: FixtureData) {
        guard current == .ended else { return }
        Task {
            while data.layer.session.me == nil { try? await Task.sleep(for: .milliseconds(50)) }
            try? await Task.sleep(for: .seconds(1))
            try? await data.auth.signOut()
        }
    }

    @MainActor static func challenge(_ app: AppModel) {
        guard current == .challenged else { return }
        Task {
            try? await Task.sleep(for: .seconds(1))
            app.show(
                UserNotice(
                    id: "chl:K3F9QXAB:invited", text: "salty_sven challenges you to a new game (5+3)",
                    action: .init(title: "Accept", route: .join(code: "K3F9QXAB")), seconds: 60))
        }
    }

    @MainActor static func reconnect(_ connectivity: Connectivity) {
        guard current == .reconnects else { return }
        Task {
            connectivity.changed(true)
            try? await Task.sleep(for: .seconds(10))
            connectivity.changed(false)
        }
    }
}

/// Somebody is signed in, and the server never says who.
@MainActor @Observable
private final class UnansweredSession: SessionStoreProtocol {
    private(set) var state = SessionState.signedIn
    let me: Me? = nil
    let loadError: APIError?

    init(_ error: APIError) { loadError = error }

    func refresh() async throws(APIError) {
        try? await Task.sleep(for: .milliseconds(700))
        throw loadError!
    }
    func update(_ change: @MainActor (inout Me) -> Void) {}
    func signOut() async { state = .signedOut }
}

/// Tells scripts/screenshot.sh that the first screen is there.
enum DebugSignals {
    static func ready() {
        guard let id = Bundle.main.bundleIdentifier else { return }
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("\(id).ready" as CFString), nil, nil, true)
    }
}
#endif
