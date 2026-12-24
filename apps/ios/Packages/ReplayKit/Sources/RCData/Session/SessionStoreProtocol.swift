import Foundation
import Observation

public enum SessionState: String, Hashable, Sendable {
    /// The session is being restored at launch. Show nothing but the launch screen.
    case restoring
    case signedOut
    /// Signed in. `me` may still be nil for a moment when nothing is cached.
    case signedIn
}

/// Who is signed in and what they may use. Views read it directly: implementations are `@Observable`.
@MainActor
public protocol SessionStoreProtocol: AnyObject, Observable, Sendable {
    var state: SessionState { get }
    var me: Me? { get }
    /// Set when `me` could not be loaded and nothing is cached.
    var loadError: APIError? { get }
    /// Nobody is signed in because the session ended by itself: it expired, or another device ended it. False after the
    /// person signed out, and from the next sign-in on.
    var endedElsewhere: Bool { get }

    /// Fetches `/api/me` again: at launch, on foreground when older than 5 minutes, after every 402.
    func refresh() async throws(APIError)
    /// `refresh()`, when the last answer is older than five minutes.
    func refreshIfStale() async
    /// Changes the cached `me` at once (an event of the user room, the answer of a PATCH).
    func update(_ change: @MainActor (inout Me) -> Void)
    /// Sends what is queued, forgets every cache of this person and ends the session.
    func signOut() async
}

extension SessionStoreProtocol {
    public var endedElsewhere: Bool { false }
    public var isSignedIn: Bool { state == .signedIn }
    public var isMember: Bool { me?.entitlement.member ?? false }

    public func refreshIfStale() async { try? await refresh() }

    public func flag(_ name: String) -> Bool { me?.flags[name] ?? false }
}
