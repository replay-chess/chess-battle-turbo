import Foundation
import RCChess
import RCData

/// The words of the Learn screens that are built from data (docs/native/analysis/09 §5). No views here, so every rule can
/// be tested.
enum LearnText {
    static func count(_ n: Int, _ one: String) -> String { "\(n.formatted(.number.locale(english))) \(n == 1 ? one : one + "s")" }

    /// The app speaks English everywhere, also on a phone with another language: "3,149 openings".
    static let english = Locale(identifier: "en_GB")

    // MARK: Legends

    static func era(_ era: LegendCard.Era?) -> String? {
        switch era {
        case .romantic: "Romantic"
        case .classical: "Classical"
        case .soviet: "Soviet"
        case .modern: "Modern"
        case .unknown, nil: nil
        }
    }

    /// The order of the filter and of the guide.
    static let eras: [LegendCard.Era] = [.romantic, .classical, .soviet, .modern]

    /// "1837–1884 · Romantic · Attack"
    static func legendMeta(_ legend: LegendCard) -> String { line([span(legend.years), era(legend.eraKey), legend.style]) }

    /// "1837–1884 · New Orleans · Romantic era · Attack"
    static func legendFacts(_ page: LegendPage) -> String {
        line([span(page.card.years), page.birthPlace, era(page.card.eraKey).map { "\($0) era" }, page.card.style])
    }

    /// "12 positions · 5 lessons". Lessons are left out when there are none, positions when only lessons exist.
    static func legendCounts(_ legend: LegendCard) -> String {
        line([
            legend.positionsCount > 0 || legend.lessonsCount == 0 ? count(legend.positionsCount, "position") : nil,
            legend.lessonsCount > 0 ? count(legend.lessonsCount, "lesson") : nil,
        ])
    }

    /// "Tal" from "Mikhail Tal"
    static func shortName(_ name: String) -> String { name.split(whereSeparator: \.isWhitespace).last.map(String.init) ?? name }

    // MARK: Positions

    /// "kingsideAttack" → "Kingside attack"
    static func theme(_ key: String) -> String {
        let words = key.replacing(#/([a-z0-9])([A-Z])/#) { "\($0.output.1) \($0.output.2)" }.lowercased()
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// "Wijk aan Zee · 1999"
    static func event(_ event: String?, _ year: Int?, round: String? = nil) -> String { line([event, year.map(String.init), round]) }

    /// "Wijk aan Zee, 1999 · White to move"
    static func positionRow(_ position: PositionCard) -> String {
        line([
            [position.event?.trimmed, position.year.map(String.init)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "),
            toMove(position.sideToMove),
        ])
    }

    static func toMove(_ side: Side) -> String { "\(side.name) to move" }

    static func clock(_ seconds: ClockSeconds) -> ClockSetting {
        ClockSetting(initialSeconds: seconds.initialSeconds, incrementSeconds: seconds.incrementSeconds)
    }

    /// "5+3 Blitz"
    static func clockTag(_ seconds: ClockSeconds) -> String {
        let clock = clock(seconds)
        return "\(clock.label) \(GameSpeed.of(clock).rawValue.capitalized)"
    }

    // MARK: Openings

    /// "C50 · Open game · 1.e4 e5 2.Nf3"
    static func openingFacts(_ page: OpeningPage) -> String {
        line([page.eco, EcoFamily(page.family)?.label ?? EcoFamily(eco: page.eco)?.label, page.line])
    }

    // MARK: Search

    /// Without accents and capitals, with single spaces.
    static func folded(_ text: String) -> String {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Every word that was typed starts a word of the name: "j pol" finds Judit Polgár.
    static func matches(_ name: String, _ query: String) -> Bool {
        let words = tokens(name)
        return tokens(query).allSatisfy { typed in words.contains { $0.hasPrefix(typed) } }
    }

    private static func tokens(_ text: String) -> [Substring] {
        folded(text).split { $0 == " " || $0 == "-" || $0 == "'" || $0 == "’" || $0 == "." }
    }

    /// What is sent for a search of the openings: "1. e4 e5 2.Nf3" → "e4 e5 nf3", at most 64 characters.
    static func openingQuery(_ text: String) -> String {
        String(folded(folded(text).replacing(#/\b\d+\.(?:\.\.)?/#, with: " ")).prefix(64)).trimmed
    }

    /// The parts that are there, with a middle dot between them.
    static func line(_ parts: [String?]) -> String {
        parts.compactMap { $0?.trimmed }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// "1936-1992" → "1936–1992"
    private static func span(_ years: String) -> String { years.replacing("-", with: "–") }
}

extension String {
    /// With curly apostrophes, for words that other code or the server writes with straight ones.
    var curly: String { replacing("'", with: "’") }

    /// A line never begins with the dot between two facts.
    var wrapped: String { replacing(" · ", with: "\u{A0}· ") }

    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// The five families of the ECO code, with the web's words (`apps/web/lib/catalog/eco.ts`).
enum EcoFamily: String, CaseIterable, Hashable {
    case a, b, c, d, e

    init?(_ letter: String) { self.init(rawValue: letter.lowercased()) }
    init?(eco: String) { self.init(String(eco.prefix(1))) }

    var letter: String { rawValue.uppercased() }

    var name: String {
        switch self {
        case .a: "Flank Openings"
        case .b: "Semi-Open Games"
        case .c: "Open Games & French Defense"
        case .d: "Closed & Semi-Closed Games"
        case .e: "Indian Defences"
        }
    }

    var description: String {
        switch self {
        case .a: "characterized by moves like 1.c4, 1.Nf3, or 1.f4, aiming to control the center indirectly"
        case .b:
            "where Black responds to 1.e4 with something other than 1...e5, including the Sicilian Defense, Caro-Kann, and Pirc"
        case .c: "beginning with 1.e4 e5 or 1.e4 e6, including the Italian Game, Ruy Lopez, and French Defense"
        case .d: "arising from 1.d4 d5, including the Queen’s Gambit, Slav Defense, and related systems"
        case .e: "where Black responds to 1.d4 with 1...Nf6, including the Nimzo-Indian, Queen’s Indian, and King’s Indian"
        }
    }

    /// "Flank Openings: characterized by …": before the first move of a line.
    var intro: String { "\(name): \(description)." }

    /// The chip: "A · Flank"
    var chip: String {
        switch self {
        case .a: "A · Flank"
        case .b: "B · Semi-open"
        case .c: "C · Open"
        case .d: "D · Closed"
        case .e: "E · Indian"
        }
    }

    /// In the line of one opening: "Open game"
    var label: String {
        switch self {
        case .a: "Flank opening"
        case .b: "Semi-open game"
        case .c: "Open game"
        case .d: "Closed game"
        case .e: "Indian defence"
        }
    }
}
