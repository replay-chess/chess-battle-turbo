import Foundation
import Testing

@testable import RCChess

/// Time that moves only when a test says so.
final class ManualTime: Sendable {
    private struct State {
        var now: Milliseconds
        var sleepers: [UUID: (until: Milliseconds, continuation: CheckedContinuation<Void, any Error>)] = [:]
    }

    private let state: Mutex<State>

    init(_ now: Milliseconds) { state = Mutex(State(now: now)) }

    var now: Milliseconds { state.withLock(\.now) }
    var time: BotGameTime { BotGameTime(now: { self.now }, sleep: { try await self.sleep($0) }) }

    /// Milliseconds until each sleeper wakes, the next first.
    var pending: [Milliseconds] {
        state.withLock { state in state.sleepers.values.map { $0.until - state.now }.sorted() }
    }

    func advance(_ milliseconds: Milliseconds) {
        let due = state.withLock { state in
            state.now += milliseconds
            let due = state.sleepers.filter { $0.value.until <= state.now }
            for id in due.keys { state.sleepers[id] = nil }
            return due.values.sorted { $0.until < $1.until }.map(\.continuation)
        }
        for continuation in due { continuation.resume() }
    }

    private func sleep(_ milliseconds: Milliseconds) async throws {
        try Task.checkCancellation()
        guard milliseconds > 0 else { return }
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let isCancelled = state.withLock { state in
                    if Task.isCancelled { return true }
                    state.sleepers[id] = (state.now + milliseconds, continuation)
                    return false
                }
                if isCancelled { continuation.resume(throwing: CancellationError()) }
            }
        } onCancel: {
            state.withLock { $0.sleepers.removeValue(forKey: id)?.continuation }?.resume(throwing: CancellationError())
        }
    }
}

/// `Synchronization.Mutex` needs a newer system than the package.
final class Mutex<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()

    init(_ value: Value) { self.value = value }

    func withLock<Result>(_ body: (inout Value) -> Result) -> Result {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

/// Waits until other tasks have made something true.
@MainActor
func eventually(
    _ what: String = "", sourceLocation: SourceLocation = #_sourceLocation, _ condition: () -> Bool
) async {
    let deadline = ContinuousClock.now + .seconds(10)
    while !condition() {
        guard ContinuousClock.now < deadline else {
            Issue.record("Never became true: \(what)", sourceLocation: sourceLocation)
            return
        }
        try? await Task.sleep(for: .milliseconds(1))
    }
}
