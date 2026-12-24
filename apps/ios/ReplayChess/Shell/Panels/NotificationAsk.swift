import Foundation
import RCData

/// When the app may bring up its question about notifications (`docs/native/analysis/11` §7.3). These are facts about the
/// device, not about a person, so they stay after a sign-out.
@MainActor
struct NotificationAsk {
    private enum Key {
        static let asked = "push.asked"
        static let notNow = "push.notNowAt"
    }
    private static let pause: TimeInterval = 30 * 24 * 60 * 60

    let defaults: UserDefaults

    func allows(_ entry: NotificationPromptEntry, permission: PushPermission, now: Date) -> Bool {
        switch entry {
        case .settings: return true
        case .challenge: return permission == .notDetermined
        case .reviewComplete, .bankAdd:
            guard permission == .notDetermined, !defaults.bool(forKey: Key.asked) else { return false }
            guard let refused = defaults.object(forKey: Key.notNow) as? Date else { return true }
            return now.timeIntervalSince(refused) >= Self.pause
        }
    }

    func shown(_ entry: NotificationPromptEntry) {
        if entry == .reviewComplete || entry == .bankAdd { defaults.set(true, forKey: Key.asked) }
    }

    func refused(now: Date) { defaults.set(now, forKey: Key.notNow) }

    /// "Reminders are on. Next one today at 19:00."
    static func confirmation(next: Date?, now: Date, zone: TimeZone = .current) -> String {
        guard let next else { return "Push is on for this device." }
        let formatter = DateFormatter()
        formatter.timeZone = zone
        formatter.locale = Locale(identifier: "en_GB")
        formatter.dateFormat = "HH:mm"
        return "Reminders are on. Next one \(NoticeText.day(next, now: now, zone: zone)) at \(formatter.string(from: next))."
    }
}
