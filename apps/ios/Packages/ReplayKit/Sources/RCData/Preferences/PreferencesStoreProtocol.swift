import Foundation
import Observation

public enum PreferencesSync: Hashable, Sendable {
    /// Nothing to send.
    case idle
    case saving
    /// Just saved: "SAVED" shows for 2.6 s.
    case saved
    /// Kept on this device: "Couldn't sync", with Retry.
    case failed
}

/// The person's preferences. Views read `value` directly: implementations are `@Observable`.
@MainActor
public protocol PreferencesStoreProtocol: AnyObject, Observable, Sendable {
    var value: Preferences { get }
    var device: DevicePreferences { get }
    var sync: PreferencesSync { get }

    /// Applies a change at once and sends the changed leaves a moment later.
    ///
    ///     prefs.update { $0.board.theme = .walnut }
    func update(_ change: (inout Preferences) -> Void)
    func updateDevice(_ change: (inout DevicePreferences) -> Void)
    func retrySync()
    /// Asks the server, for an answer that may have been given on another device. `version`: only when that is newer than
    /// what is here.
    func refresh(ifOlderThan version: Int?) async
}

extension PreferencesStoreProtocol {
    /// A store without a server has nothing to ask.
    public func refresh(ifOlderThan version: Int?) async {}
}
