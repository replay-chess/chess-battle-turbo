#if os(iOS)
import Foundation
import RCChess
import UIKit

/// Tells the connection when the app leaves and comes back, and asks the system for time in between
/// (docs/native/analysis/03 §20).
@MainActor
public final class RealtimeAppLifecycle {
    /// Without a game, a search or a payment that waits, the socket is not worth more time than this.
    private static let idleTime: Milliseconds = 10_000

    private let connection: RealtimeConnection
    private var task = UIBackgroundTaskIdentifier.invalid
    private var idleTimer: RealtimeTimer?
    private var observers: [any NSObjectProtocol] = []

    public init(_ connection: RealtimeConnection) {
        self.connection = connection
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.enterBackground() }
            },
            center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.enterForeground() }
            },
        ]
    }

    private func enterBackground() {
        connection.enterBackground()
        guard connection.status != .idle else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "realtime") { [weak self] in
            MainActor.assumeIsolated { self?.suspend() }
        }
        guard !connection.hasCriticalHold else { return }
        idleTimer = connection.time.after(Self.idleTime) { [weak self] in self?.suspend() }
    }

    private func suspend() {
        connection.suspend()
        endTask()
    }

    private func enterForeground() {
        endTask()
        connection.enterForeground()
    }

    private func endTask() {
        idleTimer?.cancel()
        idleTimer = nil
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
#endif
