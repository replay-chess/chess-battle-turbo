import RCChess
import RCData

/// The words of Home (07 §3.3; the web's `components/home/copy.ts`). Days and times come ready-made from the server.
enum HomeText {
    static func greeting(_ home: Home) -> String {
        guard home.state != .newUser else { return "Welcome, \(home.greeting.name)." }
        let part =
            switch home.greeting.part {
            case .morning: "Good morning"
            case .afternoon: "Good afternoon"
            case .evening: "Good evening"
            case .unknown: "Hello"
            }
        return "\(part), \(home.greeting.name)."
    }

    /// The pills under the greeting.
    static func pills(_ home: Home) -> [String] {
        guard home.state != .newUser else { return [] }
        return [home.stats.ratingLabel?.headline, "\(count(home.stats.gamesThisWeek, "game")) this week"].compactMap { $0 }
    }

    static func count(_ n: Int, _ noun: String) -> String { "\(n) \(noun)\(n == 1 ? "" : "s")" }

    // MARK: Import

    static func importTitle(_ row: Home.Importing) -> String {
        "Importing \(row.imported)" + (row.total.map { " / \($0)" } ?? "") + " games"
    }

    static func importNote(_ row: Home.Importing) -> String {
        let provider = row.provider == .lichess ? "Lichess" : "Chess.com"
        guard let seconds = row.etaSec else { return provider }
        let left =
            switch seconds {
            case ..<60: "less than a minute left"
            case ..<3600: "about \(rounded(seconds, by: 60)) min left"
            default: "about \(rounded(seconds, by: 3600)) h left"
            }
        return "\(provider) · \(left)"
    }

    private static func rounded(_ n: Int, by unit: Int) -> Int { Int((Double(n) / Double(unit)).rounded()) }

    // MARK: Continue

    static func title(_ next: Home.Continue) -> String { next.kind == .clean ? "A Clean Game" : "Review With the Coach" }
    static func button(_ next: Home.Continue) -> String { next.kind == .clean ? "Open Review" : "Start Review" }

    /// "Two Knights Defence vs tal_fan_77 (1203). You lost on move 28. The coach found 3 moments; the first is on the board."
    static func sentence(_ next: Home.Continue) -> String {
        let who = next.opponent + (next.opponentRating.map { " (\($0))" } ?? "")
        let line = "\(next.openingName ?? "Your game") vs \(who)."
        let result =
            switch next.result {
            case .win: "You won on move \(next.endMove)."
            case .loss: "You lost on move \(next.endMove)."
            case .draw: "Drawn on move \(next.endMove)."
            case .unknown: ""
            }
        return [line, result, finding(next)].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private static func finding(_ next: Home.Continue) -> String {
        switch next.kind {
        case .moments where next.keyMomentCount == 1: "The coach found 1 moment; it is on the board."
        case .moments: "The coach found \(next.keyMomentCount) moments; the first is on the board."
        case .clean: next.accuracy.map { "Clean game · accuracy \($0)." } ?? "Clean game."
        case .analysing: moves(next.analysis).map { "Analysing · \($0.done) of \($0.total) moves." } ?? "Analysing · queued."
        case .unknown: ""
        }
    }

    /// Whole moves instead of half-moves. Nil while the game waits for its turn.
    static func moves(_ analysis: Home.Continue.Analysis) -> (done: Int, total: Int)? {
        guard analysis.status != .queued, analysis.total > 0 else { return nil }
        return (max(1, (analysis.done + 1) / 2), (analysis.total + 1) / 2)
    }

    static func boardLabel(_ next: Home.Continue) -> String {
        let position = try? Chess(fen: next.fen)
        let mover = position.map { " \($0.turn.name) to move." } ?? ""
        guard next.kind == .moments else { return "Your game vs \(next.opponent), final position.\(mover)" }
        let move = next.fen.split(separator: " ").last.flatMap { Int($0) }.map { ", before move \($0)" } ?? ""
        return "Your game vs \(next.opponent)\(move).\(mover)"
    }

    // MARK: The bank

    static func bankLine(_ home: Home) -> String {
        let bank = home.bank
        if home.state == .newUser || bank.total == 0 { return "Mistakes from your games land here as puzzles." }
        if bank.due == 0 {
            guard let next = bank.nextBatch else { return "Nothing due." }
            return "Nothing due. Next batch \(next.whenLabel ?? "at \(next.atLabel)")."
        }
        guard let theme = bank.topTheme else {
            return bank.total == 1 ? "1 position in your bank." : "\(bank.total) positions in your bank."
        }
        return switch theme.source {
        case "phase": "\(theme.n) of your \(bank.total) bank positions \(theme.n == 1 ? "is" : "are") from the \(theme.label.lowercased())."
        case "weakness": "\(theme.label) is your top weakness (\(theme.n) in bank)."
        default: "\(theme.label) is your most common mistake (\(theme.n) in bank)."
        }
    }

    enum BankButton: Equatable {
        case howItWorks, review(Int), open

        var title: String {
            switch self {
            case .howItWorks: "How It Works"
            case .review(let due): "Review \(due) · About \(minutes(due)) min"
            case .open: "Open Mistake Bank"
            }
        }

        private func minutes(_ due: Int) -> Int { max(1, Int((0.75 * Double(due)).rounded())) }
    }

    static func bankButton(_ home: Home) -> BankButton {
        home.state == .newUser || home.bank.total == 0 ? .howItWorks : home.bank.due > 0 ? .review(home.bank.due) : .open
    }

    // MARK: The week

    static func weekLine(_ week: Home.Week) -> String {
        week.games == 0 && week.puzzles == 0 ? "No games yet" : "\(count(week.games, "game")) · \(count(week.puzzles, "puzzle"))"
    }

    static func weekNote(_ home: Home) -> String? {
        home.state == .newUser ? "Play once to start your streak." : home.stats.ratingLabel?.week.map { $0.hasSuffix(".") ? $0 : "\($0)." }
    }

    // MARK: Recent games

    static func result(_ result: GameOutcome) -> String {
        switch result {
        case .win: "Win"
        case .loss: "Loss"
        case .draw: "Draw"
        case .unknown: "Game"
        }
    }

    static func recentLine(_ game: Home.RecentGame) -> String { [game.chip, game.dateLabel].compactMap { $0 }.joined(separator: " · ") }
}
