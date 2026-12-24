import RCChess
import RCData
import RCDesign

/// The words of My Games (docs/native/analysis/08 §12).
enum ArchiveText {
    /// The second line of a row. `isBusy`: a spinner stands before it.
    static func note(_ row: GameRow) -> (text: String, isBusy: Bool) {
        switch row.analysisStatus {
        case .done:
            if let headline = row.headline, !headline.isEmpty { return (headline, false) }
            return (row.accuracy.map { "Reviewed · accuracy \($0)" } ?? "Reviewed", false)
        case .queued, .running: return ("Analysing", true)
        case .failed: return ("Analysis paused", false)
        case .skipped: return ("Too short to review", false)
        case .none, .unknown: return ("Not reviewed yet", false)
        }
    }

    static func rating(_ opponent: GameRow.Opponent) -> String? {
        opponent.rating.map { "\($0)\(opponent.provisional == true ? "?" : "")" }
    }

    /// "+8", "−6", "0", "—"
    static func delta(_ value: Int?) -> String {
        guard let value else { return "—" }
        return value > 0 ? "+\(value)" : value < 0 ? "−\(-value)" : "0"
    }

    static func result(_ result: GameOutcome) -> (title: String, tone: RCTone) {
        switch result {
        case .win: ("Win", .good)
        case .loss: ("Loss", .bad)
        case .draw, .unknown: ("Draw", .neutral)
        }
    }

    /// One sentence for VoiceOver.
    static func spoken(_ row: GameRow) -> String {
        var parts = ["\(result(row.result).title) against \(row.opponent.name)"]
        if let rating = row.opponent.rating { parts[0] += ", \(rating)" }
        parts.append(note(row).text.replacing(" · ", with: ", "))
        parts.append(row.playedAtLabel)
        if let delta = row.ratingDelta, delta != 0 { parts.append("Rating \(delta > 0 ? "plus" : "minus") \(abs(delta))") }
        return parts.joined(separator: ". ")
    }

    static func source(_ source: GamesFilter.Source?) -> String {
        switch source {
        case nil: "All"
        case .replay: "Replay Chess"
        case .chesscom: "Chess.com"
        case .lichess: "Lichess"
        }
    }

    static func result(_ result: GamesFilter.Result) -> String {
        switch result {
        case .win: "Wins"
        case .loss: "Losses"
        case .draw: "Draws"
        }
    }

    static func speed(_ speed: GamesFilter.Speed) -> String { speed.rawValue.prefix(1).uppercased() + speed.rawValue.dropFirst() }

    /// "Show 24 Games"
    static func showButton(_ total: Int?) -> String { total.map { "Show \($0) \($0 == 1 ? "Game" : "Games")" } ?? "Show Games" }

    /// "Importing 212 / 480"
    static func importing(_ run: ImportRun) -> String {
        let site = run.provider == .lichess ? "Lichess" : "Chess.com"
        return run.total.map { "Importing from \(site) · \(run.imported) / \($0)" } ?? "Importing from \(site)"
    }

    struct Empty: Equatable {
        enum Action: Equatable { case play, importGames, clearSearch, clearFilters, linkAccount }
        var title: String?
        var message: String
        var primary: Action?
        var link: Action?
    }

    /// Why the list is empty, and what helps.
    static func empty(_ filter: GamesFilter, isLinked: Bool, canImport: Bool) -> Empty {
        var other = filter
        other.source = nil
        if other.isEmpty, let source = filter.source {
            let name = self.source(source)
            guard source != .replay else {
                return Empty(message: "No Replay Chess games yet. Play a game and the coach reviews it here.", primary: .play)
            }
            return isLinked
                ? Empty(message: "No \(name) games yet. They appear here as they import.")
                : Empty(message: "No \(name) games yet. Link your account to import them.", primary: canImport ? .linkAccount : nil)
        }
        if filter.isEmpty {
            return Empty(
                title: "No games yet",
                message: canImport
                    ? "Play or import games. Every game you finish gets a coach review here." : "Play a game and the coach reviews it here.",
                primary: .play, link: canImport ? .importGames : nil)
        }
        var withoutSearch = filter
        withoutSearch.search = nil
        withoutSearch.source = nil
        if let search = filter.search, withoutSearch.isEmpty {
            return Empty(message: "No games match “\(search)”.", primary: .clearSearch)
        }
        return Empty(message: "No games match these filters.", primary: .clearFilters)
    }
}

extension GamesFilter {
    /// What the Filter button counts and the chips show: not the search, not the tab.
    enum Chip: Hashable {
        case result(Result), speed(Speed), moments, tournament

        var title: String {
            switch self {
            case .result(let result): ArchiveText.result(result)
            case .speed(let speed): ArchiveText.speed(speed)
            case .moments: "With moments"
            case .tournament: "One arena"
            }
        }
    }

    var chips: [Chip] {
        Result.allCases.filter(results.contains).map(Chip.result) + Speed.allCases.filter(speeds.contains).map(Chip.speed)
            + (momentsOnly ? [.moments] : []) + (tournament == nil ? [] : [.tournament])
    }

    mutating func remove(_ chip: Chip) {
        switch chip {
        case .result(let result): results.remove(result)
        case .speed(let speed): speeds.remove(speed)
        case .moments: momentsOnly = false
        case .tournament: tournament = nil
        }
    }

    mutating func clearChips() { chips.forEach { remove($0) } }

    /// The search as the server takes it: 2 to 40 characters, else none.
    static func search(_ text: String) -> String? {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.count < 2 ? nil : String(clean.prefix(40))
    }
}
