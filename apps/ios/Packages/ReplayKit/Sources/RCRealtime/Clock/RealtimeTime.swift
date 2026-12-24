import Foundation
import RCChess

/// The device's time and timers for everything in this module. Tests put a clock here that they move by hand.
public protocol RealtimeTime: Sendable {
    /// Milliseconds since 1970. It starts at the wall clock and then only counts: changing the device's time does not move
    /// it, and it goes on while the app is suspended.
    var nowMs: Milliseconds { get }
    /// Runs `action` once, later. Keep the timer: dropping it does not stop it, `cancel()` does.
    @MainActor @discardableResult
    func after(_ delay: Milliseconds, _ action: @escaping @MainActor () -> Void) -> RealtimeTimer
}

@MainActor
public final class RealtimeTimer {
    private var onCancel: (@MainActor () -> Void)?
    public init(onCancel: @escaping @MainActor () -> Void) { self.onCancel = onCancel }

    public func cancel() {
        onCancel?()
        onCancel = nil
    }
}

public struct SystemTime: RealtimeTime {
    public static let shared = SystemTime()
    private let wall = Milliseconds(Date().timeIntervalSince1970 * 1000)
    private let start = ContinuousClock.now

    public var nowMs: Milliseconds { wall + (ContinuousClock.now - start).milliseconds }

    @MainActor @discardableResult
    public func after(_ delay: Milliseconds, _ action: @escaping @MainActor () -> Void) -> RealtimeTimer {
        let task = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(max(0, delay)), clock: .continuous) } catch { return }
            action()
        }
        return RealtimeTimer { task.cancel() }
    }
}

extension Duration {
    var milliseconds: Milliseconds {
        let (s, atto) = components
        return Milliseconds(s) * 1000 + Milliseconds(atto / 1_000_000_000_000_000)
    }
}
