import Foundation

/// The rules of the name and the bio (`packages/contracts/src/http/profile.rules.ts`). The server checks them again.
enum ProfileRules {
    static let nameMax = 24
    static let bioMax = 160

    static func name(_ raw: String) -> String {
        raw.precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func nameProblem(_ raw: String) -> String? {
        let name = name(raw)
        // The server counts UTF-16 units.
        if name.utf16.count < 3 { return "Use at least 3 characters." }
        if name.utf16.count > nameMax { return "Use 24 characters or fewer." }
        return name.wholeMatch(of: /[\p{L}\p{N} .\-]+/) == nil ? "Letters, numbers, spaces, dots and dashes only." : nil
    }

    static func bio(_ raw: String) -> String {
        raw.replacing(/\s*[\r\n]+\s*/, with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func bioProblem(_ raw: String) -> String? {
        let bio = bio(raw)
        if bio.utf16.count > bioMax { return "Keep it to 160 characters." }
        return bio.firstMatch(of: link) == nil ? nil : "No links in your bio."
    }

    private nonisolated(unsafe) static let link =
        /(?:[a-z][a-z0-9+.\-]*:\/\/|\bwww\.|[^\s@]+@[^\s@]+\.[a-z]{2,}|\b[a-z0-9\-]{2,}\.(?:com|net|org|io|gg|tv|me|co|app|dev|xyz|ly|link|info|biz|ru|cn|in|uk|de|fr|site|online|shop|click|top)\b)/
        .ignoresCase()
}

enum Countries {
    struct Country: Identifiable, Hashable, Sendable {
        let id: String
        let name: String
    }

    /// Every country by name, in the app's language.
    static let all: [Country] = Locale.Region.isoRegions
        .filter { $0.identifier.count == 2 && $0.identifier.allSatisfy(\.isLetter) && !["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ", "AC", "CP", "CQ", "DG", "EA", "IC", "TA", "XK"].contains($0.identifier) }
        .map { Country(id: $0.identifier, name: name($0.identifier) ?? $0.identifier) }
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }

    static func name(_ code: String) -> String? { ProfileText.english.localizedString(forRegionCode: code) }

    static func search(_ query: String) -> [Country] {
        let text = query.trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? all : all.filter { $0.name.localizedStandardContains(text) || $0.id == text.uppercased() }
    }
}
