import os

/// Whose turn it is on this device. Each request takes the number of the visit it was made in; at a sign-out the visit ends
/// and the number changes. An answer that comes later belongs to nobody: it is not stored and not handed on, and a request
/// that would be repeated is not sent with the next person's token.
final class Visits: Sendable {
    struct Visit: Hashable, Sendable {
        fileprivate var number = 0
        /// False from a sign-out to the next sign-in. Clerk may still have the old session then, but its token is not used.
        fileprivate(set) var isOpen = true
    }

    /// Open at first: at launch the session is restored, or nobody is there and there is no token.
    private let state = OSAllocatedUnfairLock(initialState: Visit())

    var current: Visit { state.withLock { $0 } }

    /// Still the same person. A guest's request goes on when somebody signs in: it carries no token to the end.
    func isCurrent(_ visit: Visit) -> Bool { state.withLock { $0.number == visit.number } }

    func end() {
        state.withLock {
            $0.number += 1
            $0.isOpen = false
        }
    }

    func begin() { state.withLock { $0.isOpen = true } }
}
