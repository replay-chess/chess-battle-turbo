import Foundation
import Observation

public enum PushPermission: String, Hashable, Sendable {
    /// Never asked.
    case notDetermined
    case denied
    case allowed
}

/// Remote notifications of this device. The app target implements it.
@MainActor
public protocol PushProtocol: AnyObject, Observable, Sendable {
    var permission: PushPermission { get }
    /// True when the server has this device's token.
    var isRegistered: Bool { get }
    /// When the server sends this person's next training reminder, as it said when this device was registered.
    var nextReminderAt: Date? { get }

    /// Shows the system question when it was never asked, then registers. Call it from a button, never at launch.
    func enable() async -> PushPermission
    /// The switch in Settings: forgets this device on the server until `enable()` is called again.
    func disable() async
    /// Call it before the session ends: forgets this device on the server, but keeps the person's wish, so that the next
    /// sign-in on this device registers it again.
    func detach() async
}

extension PushProtocol {
    public var nextReminderAt: Date? { nil }
}
