import Foundation

/// Keeps the analytics choice of this device and of the account together (docs/native/analysis/11 §13).
///
/// The device's choice counts on this device at once. It goes to the server as the proof of consent, and to an account
/// only when the person made it: signed in, or signed out just before signing in.
@MainActor
final class ConsentSync {
    private enum Key {
        static let id = "rc.consent.id"
        /// When the choice was made that no account has yet.
        static let unsent = "rc.consent.unsent"
    }

    private let api: any APIClientProtocol
    private let defaults: UserDefaults

    init(api: any APIClientProtocol, defaults: UserDefaults) {
        self.api = api
        self.defaults = defaults
    }

    /// 16 random characters, one id per installation.
    private var anonymousID: String {
        if let id = defaults.string(forKey: Key.id) { return id }
        let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        let id = String((0..<16).map { _ in letters.randomElement()! })
        defaults.set(id, forKey: Key.id)
        return id
    }

    func made(_ choice: DevicePreferences.Consent, signedIn: Bool) {
        defaults.set(choice.decidedAt, forKey: Key.unsent)
        Task { await send(choice, isForAccount: signedIn) }
    }

    @discardableResult
    private func send(_ choice: DevicePreferences.Consent, isForAccount: Bool) async -> Bool {
        do throws(APIError) {
            _ = try await api.send(.setConsent(ConsentUpdate(analytics: choice.analytics, anonId: anonymousID)))
            if isForAccount { defaults.removeObject(forKey: Key.unsent) }
            return true
        } catch {
            return false
        }
    }

    /// After a sign-in: the choice that this device has to take over from the account, or nil.
    func signedIn(device: DevicePreferences.Consent?) async -> DevicePreferences.Consent? {
        // 404: the server keeps no choices. Without an answer nothing changes; the next launch asks again.
        guard let stored = try? await api.value(.consent()) else { return nil }
        let account = stored.consent
        if let device, let unsent = defaults.object(forKey: Key.unsent) as? Date, unsent == device.decidedAt,
            account.map({ $0.at < device.decidedAt }) ?? true
        {
            await send(device, isForAccount: true)
            return nil
        }
        defaults.removeObject(forKey: Key.unsent)
        guard let account else { return nil }
        let choice = DevicePreferences.Consent(analytics: account.analytics, replay: false, decidedAt: account.at)
        return choice == device ? nil : choice
    }
}
