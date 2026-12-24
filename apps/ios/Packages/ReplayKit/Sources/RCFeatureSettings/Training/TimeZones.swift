import Foundation

/// Time zones as people know them: "London", not "Europe/London".
enum TimeZones {
    struct Zone: Identifiable, Equatable {
        var id: String
        /// "New York"
        var city: String
        /// "America"
        var region: String
        /// "UTC-05:00"
        var offset: String
        var seconds: Int
    }

    static func city(_ id: String) -> String {
        id.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? id
    }

    /// All zones with a city, from west to east.
    static func all(at date: Date = .now) -> [Zone] {
        TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") && !$0.hasPrefix("Etc/") }.compactMap { zone($0, at: date) }
            .sorted { ($0.seconds, $0.city) < ($1.seconds, $1.city) }
    }

    static func zone(_ id: String, at date: Date = .now) -> Zone? {
        guard let zone = TimeZone(identifier: id) else { return nil }
        let seconds = zone.secondsFromGMT(for: date), minutes = abs(seconds) / 60
        let offset = "UTC\(seconds < 0 ? "-" : "+")\(String(format: "%02d:%02d", minutes / 60, minutes % 60))"
        return Zone(
            id: id, city: city(id), region: id.split(separator: "/").first.map(String.init) ?? "", offset: offset, seconds: seconds)
    }

    static func search(_ text: String, in zones: [Zone]) -> [Zone] {
        let words = text.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else { return zones }
        return zones.filter { zone in
            [zone.city, zone.region, zone.offset, zone.id].contains { $0.localizedCaseInsensitiveContains(words) }
        }
    }

    /// Two names of the same clock ("Asia/Calcutta" and "Asia/Kolkata").
    static func isSameClock(_ one: String, _ other: String, at date: Date = .now) -> Bool {
        if one == other { return true }
        guard let a = TimeZone(identifier: one), let b = TimeZone(identifier: other) else { return false }
        // Winter and summer.
        return [0, 91, 182, 273].allSatisfy { days in
            let day = date.addingTimeInterval(Double(days) * 86_400)
            return a.secondsFromGMT(for: day) == b.secondsFromGMT(for: day)
        }
    }
}
