import Foundation
import RCData
import RCDesign

/// The words and numbers of a profile (`apps/web/features/profile/{copy,model}.ts`).
enum ProfileText {
    /// "BLITZ 1184 · 412 GAMES · CHESS.COM"
    static func meta(_ player: PlayerProfile.Player, isOwn: Bool) -> String {
        var parts: [String] = []
        if let headline = player.headline {
            let pool = TimeClass(rawValue: headline.label.lowercased())
            let isProvisional = pool.flatMap(player.rating)?.provisional ?? false
            parts.append("\(headline.label) \(rating(headline.rating, isProvisional: isProvisional))")
        }
        if let games = player.gamesTotal {
            let imported = isOwn && (player.gamesImported ?? 0) > 0
            parts.append("\(number(games)) \(games == 1 ? "game" : "games")\(imported ? " incl. imported" : "")")
        }
        if let linked = player.linked.first { parts.append(linked.provider.displayName) }
        return parts.joined(separator: " · ")
    }

    static func joined(_ date: Date) -> String {
        "Joined \(date.formatted(Date.FormatStyle(locale: english, timeZone: .gmt).month(.abbreviated).year()))"
    }

    static func rating(_ rating: Int, isProvisional: Bool) -> String { "\(rating)\(isProvisional ? "?" : "")" }

    static func number(_ n: Int) -> String { n.formatted(.number.locale(english)) }

    /// "+38", "−12", "±0"
    static func signed(_ n: Int) -> String { n == 0 ? "±0" : n > 0 ? "+\(n)" : "−\(abs(n))" }

    static func day(_ date: Date) -> String { date.formatted(Date.FormatStyle(locale: english).day().month(.abbreviated).year()) }

    /// "Dec 24": the server's words for the day of a game, else its date.
    static func result(_ result: GameOutcome) -> (word: String, tone: RCTone) {
        switch result {
        case .win: ("Win", .good)
        case .loss: ("Loss", .bad)
        case .draw, .unknown: ("Draw", .neutral)
        }
    }

    /// The second line of a game's row.
    static func about(_ row: GameRow) -> String { row.headline ?? row.positionTitle ?? row.opening?.name ?? row.tc.label }

    static func opponent(_ row: GameRow) -> String {
        guard let value = row.opponent.rating else { return "" }
        return row.opponent.kind == .bot || row.opponent.kind == .legend ? "≈\(value)" : rating(value, isProvisional: row.opponent.provisional ?? false)
    }

    /// What VoiceOver says for a row.
    static func spoken(_ row: GameRow) -> String {
        let outcome = switch row.result {
        case .win: "Won against"
        case .loss: "Lost to"
        case .draw, .unknown: "Drew with"
        }
        var parts = ["\(outcome) \(row.opponent.name)"]
        if let value = row.opponent.rating { parts[0] += ", rated \(value)" }
        parts += [about(row), row.playedAtLabel]
        if let delta = row.ratingDelta { parts.append("rating \(delta < 0 ? "minus" : "plus") \(abs(delta))") }
        return parts.joined(separator: ", ")
    }

    static func headToHead(_ h: PlayerRelation.HeadToHead) -> String {
        "\(h.w) \(h.w == 1 ? "win" : "wins"), \(h.d) \(h.d == 1 ? "draw" : "draws"), \(h.l) \(h.l == 1 ? "loss" : "losses")"
    }

    /// The server cuts these sentences after 80 characters, also in the middle of a word.
    static func sentence(_ text: String) -> String {
        let words = text.prefix(1).uppercased() + text.dropFirst()
        guard text.count >= 79, let last = text.last, !".!?".contains(last) else { return words }
        let whole = words.split(separator: " ").dropLast().joined(separator: " ")
        return whole.trimmingCharacters(in: CharacterSet(charactersIn: ",;:")) + "…"
    }

    /// The first characters of a name that nobody has, to look for similar ones.
    static func suggestion(for missing: String) -> String {
        let clean = missing.trimmingCharacters(in: CharacterSet(charactersIn: "@ "))
        return String(clean.prefix(max(2, min(clean.count, 4))))
    }

    static let english = Locale(identifier: "en_US")
}

extension TimeClass {
    /// The three that a profile shows; another one joins them when it is the player's own.
    static func shown(with own: TimeClass?) -> [TimeClass] {
        let three: [TimeClass] = [.bullet, .blitz, .rapid]
        guard let own, !three.contains(own), own != .unknown, own != .untimed else { return three }
        return three + [own]
    }

    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

extension ChessProvider {
    var displayName: String { self == .lichess ? "Lichess" : "Chess.com" }
}

extension RatingHistory {
    /// Points at the same instant are one: the later value.
    var chart: [RCRatingPoint] {
        var out: [RCRatingPoint] = []
        for point in points {
            let date = Date(timeIntervalSince1970: TimeInterval(point.at))
            if out.last?.date == date { out.removeLast() }
            out.append(RCRatingPoint(date: date, rating: point.rating))
        }
        return out
    }
}

extension MilestoneItem {
    var art: RCArt? {
        switch kind {
        case "FIRST_REVIEW": .msFirstReview
        case "RATING_PEAK": .msRatingPeak
        case "MATE_LIKE_LEGEND": .msMateLegend
        case "LEGEND_SET": .msLegendSet
        case "TOURNAMENT_PODIUM": .msPodium
        case _ where kind.hasPrefix("REVIEWS_"): .msReviews100
        case _ where kind.hasPrefix("STREAK_"): .msStreak7
        case _ where kind.hasPrefix("BANK_FIXED_"): .msBank50
        default: nil
        }
    }

    /// Stands where the picture is not in the app.
    var symbol: RCIcon {
        switch kind {
        case "RATING_PEAK": .star
        case "LEGEND_SET", "MATE_LIKE_LEGEND": .tabLearn
        case "TOURNAMENT_PODIUM": .tournaments
        case _ where kind.hasPrefix("STREAK_"): .streak
        case _ where kind.hasPrefix("BANK_FIXED_"): .mistakeBank
        default: .tabReview
        }
    }
}

extension RCType {
    /// The name of a row or a card: like the title of a page, and it grows with the person's text size.
    static let rowTitle = RCType.buttonAuth
}
