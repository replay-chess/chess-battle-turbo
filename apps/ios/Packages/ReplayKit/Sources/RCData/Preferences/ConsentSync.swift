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
        /// Who made it, when somebody was signed in: it is never sent for another person.
        static let unsentBy = "rc.consent.unsentBy"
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

    func made(_ choice: DevicePreferences.Consent, by ref: String?) {
        defaults.set(choice.decidedAt, forKey: Key.unsent)
        defaults.set(ref, forKey: Key.unsentBy)
        Task { await send(choice, isForAccount: ref != nil) }
    }

    /// The person signs out: their choice goes up now, if it did not yet.
    func sendWaiting(_ choice: DevicePreferences.Consent?, of ref: String) async {
        guard let choice, isWaiting(choice, for: ref) else { return }
        await send(choice, isForAccount: true)
    }

    /// The person signed out. The choice still counts on this device, but it is nobody's any more.
    func forget(_ ref: String) {
        if defaults.string(forKey: Key.unsentBy) == ref { settled() }
    }

    private func settled() {
        defaults.removeObject(forKey: Key.unsent)
        defaults.removeObject(forKey: Key.unsentBy)
    }

    private func isWaiting(_ choice: DevicePreferences.Consent, for ref: String) -> Bool {
        guard defaults.object(forKey: Key.unsent) as? Date == choice.decidedAt else { return false }
        let maker = defaults.string(forKey: Key.unsentBy)
        return maker == nil || maker == ref
    }

    @discardableResult
    private func send(_ choice: DevicePreferences.Consent, isForAccount: Bool) async -> Bool {
        do throws(APIError) {
            _ = try await api.send(.setConsent(ConsentUpdate(analytics: choice.analytics, anonId: anonymousID)))
            if isForAccount { settled() }
            return true
        } catch {
            return false
        }
    }

    /// After a sign-in: the choice that this device has to take over from the account, or nil.
    func signedIn(_ ref: String, device: DevicePreferences.Consent?) async -> DevicePreferences.Consent? {
        // 404: the server keeps no choices. Without an answer nothing changes; the next launch asks again.
        guard let stored = try? await api.value(.consent()) else { return nil }
        let account = stored.consent
        if let device, isWaiting(device, for: ref), account.map({ $0.at < device.decidedAt }) ?? true {
            await send(device, isForAccount: true)
            return nil
        }
        settled()
        guard let account else { return nil }
        let choice = DevicePreferences.Consent(analytics: account.analytics, replay: false, decidedAt: account.at)
        return choice == device ? nil : choice
    }
}
