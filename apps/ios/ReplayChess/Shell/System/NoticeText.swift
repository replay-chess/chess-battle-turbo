import Foundation
import RCData
import RCDesign

/// One line under the top bar about planned work.
struct NoticeBanner: Equatable {
    /// The banner of the same notice in another state is another one: who closed "tomorrow" still sees "now".
    var key: String
    var kind: RCBanner.Kind
    var text: String
    var canDismiss: Bool
}

/// The words about planned work (`docs/native/analysis/11` §12, `apps/web/lib/system/notice.ts`).
enum NoticeText {
    /// How long before the work the banner comes, and how long after it the good news stays.
    private static let window: TimeInterval = 24 * 60 * 60
    private static let grace: TimeInterval = 10 * 60

    static func banner(_ notice: SystemNotice?, now: Date, zone: TimeZone = .current) -> NoticeBanner? {
        guard let notice else { return nil }
        func banner(_ kind: RCBanner.Kind, _ text: String, canDismiss: Bool = true) -> NoticeBanner {
            NoticeBanner(key: "\(notice.id):\(notice.mode.rawValue)", kind: kind, text: text, canDismiss: canDismiss)
        }
        switch notice.mode {
        case .scheduled:
            guard notice.startsAt.timeIntervalSince(now) <= window, now < notice.endsAt else { return nil }
            let day = day(notice.startsAt, now: now, zone: zone)
            return banner(.info, "Scheduled maintenance \(day) at \(time(notice.startsAt, zone: zone)). Games in progress will resume.")
        case .active:
            guard let what = paused(notice.affects) else { return nil }
            return banner(.warn, "\(what) \(backAround(notice, zone: zone))", canDismiss: false)
        case .resolved:
            guard now.timeIntervalSince(notice.endsAt) <= grace else { return nil }
            return banner(.good, "Maintenance is over. Everything is back.")
        case .unknown: return nil
        }
    }

    private static func paused(_ areas: [SystemNotice.Area]) -> String? {
        if areas.contains(.all) { return "ReplayChess is getting an upgrade." }
        var parts: [String] = []
        if areas.contains(.online) { parts.append("online play") }
        if areas.contains(.coach) { parts.append("the coach") }
        if areas.contains(.import) { parts.append("game imports") }
        guard let last = parts.popLast() else { return nil }
        let list = parts.isEmpty ? last : "\(parts.joined(separator: ", ")) and \(last)"
        let isOne = parts.isEmpty && last != "game imports"
        return "\(list.prefix(1).uppercased())\(list.dropFirst()) \(isOne ? "is" : "are") paused for maintenance."
    }

    /// "Back around 14:00 UTC (19:30 your time)."
    static func backAround(_ notice: SystemNotice, zone: TimeZone = .current) -> String { "Back around \(time(notice.endsAt, zone: zone))." }

    /// "14:00 UTC (19:30 your time)", and only "14:00 UTC" where the clocks agree.
    static func time(_ date: Date, zone: TimeZone = .current) -> String {
        let (utc, local) = (format(date, "HH:mm", .gmt), format(date, "HH:mm", zone))
        return utc == local ? "\(utc) UTC" : "\(utc) UTC (\(local) your time)"
    }

    /// "today", "tomorrow", "on Fri 20 Nov"
    static func day(_ date: Date, now: Date, zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        if calendar.isDate(date, inSameDayAs: now) { return "today" }
        if let next = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: next) { return "tomorrow" }
        return "on \(format(date, "EEE d MMM", zone))"
    }

    /// "42:00", "1:05:00", rounded up.
    static func left(_ seconds: TimeInterval) -> String {
        let all = Int(max(0, seconds).rounded(.up))
        let (hours, minutes, rest) = (all / 3600, all / 60 % 60, all % 60)
        func two(_ number: Int) -> String { number < 10 ? "0\(number)" : "\(number)" }
        return hours > 0 ? "\(hours):\(two(minutes)):\(two(rest))" : "\(two(minutes)):\(two(rest))"
    }

    /// How much of the window has passed, 0 to 1.
    static func share(_ notice: SystemNotice, now: Date) -> Double {
        let length = notice.endsAt.timeIntervalSince(notice.startsAt)
        guard length > 0 else { return 1 }
        return min(1, max(0, now.timeIntervalSince(notice.startsAt) / length))
    }

    private static func format(_ date: Date, _ pattern: String, _ zone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_GB")
        formatter.timeZone = zone
        formatter.dateFormat = pattern
        return formatter.string(from: date)
    }
}
