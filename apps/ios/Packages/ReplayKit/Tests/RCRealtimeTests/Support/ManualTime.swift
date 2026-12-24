import RCChess

@testable import RCRealtime

/// Lets everything that can run now, run.
@MainActor
func settle() async {
    for _ in 0..<60 { await Task.yield() }
}

/// A clock that only moves when a test moves it. The timers run in order, each at its own time.
final class ManualTime: RealtimeTime, @unchecked Sendable {
    private var items: [(at: Milliseconds, id: Int, run: @MainActor () -> Void)] = []
    private var ids = 0
    private(set) var nowMs: Milliseconds

    init(_ start: Milliseconds = SocketScript.plannedStart) { nowMs = start }

    @MainActor @discardableResult
    func after(_ delay: Milliseconds, _ action: @escaping @MainActor () -> Void) -> RealtimeTimer {
        ids += 1
        let id = ids
        items.append((nowMs + max(0, delay), id, action))
        return RealtimeTimer { [weak self] in self?.items.removeAll { $0.id == id } }
    }

    @MainActor
    func advance(_ milliseconds: Milliseconds) async {
        let end = nowMs + milliseconds
        await settle()
        while let next = items.min(by: { ($0.at, $0.id) < ($1.at, $1.id) }), next.at <= end {
            items.removeAll { $0.id == next.id }
            nowMs = max(nowMs, next.at)
            next.run()
            await settle()
        }
        nowMs = end
        await settle()
    }

    /// The time passes without any timer, as while the app is suspended.
    func jump(_ milliseconds: Milliseconds) { nowMs += milliseconds }
}
