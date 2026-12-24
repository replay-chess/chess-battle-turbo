import Foundation

/// A part of the app that keeps something per person. The session store tells it who is there.
@MainActor
public protocol PersonBound: AnyObject, Sendable {
    /// Somebody signed in or was restored (`user.ref`), or nobody is here any more (nil). Load or drop what is in memory.
    /// It runs before `session.me` changes, so do not ask the server here: that would hold up the first screen.
    func personChanged(_ ref: String?) async
    /// The person signs out and the session still works: send what is waiting. It gets three seconds.
    func finish() async
    /// The person signed out: delete what is on the disk.
    func forget(_ ref: String) async
}

extension PersonBound {
    public func finish() async {}
}
