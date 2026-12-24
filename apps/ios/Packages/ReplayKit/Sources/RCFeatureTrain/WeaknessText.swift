import Foundation
import RCData

/// The words of the Weakness Profile (`apps/web/components/train/weakness/copy.ts`).
enum WeaknessText {
    static let shown = 20

    static func insufficientTitle(_ games: WeaknessProfile.Games) -> String {
        if games.analysed == 0, games.inScope == 0 { return "Play or import 20 games and we can tell you what keeps costing you points" }
        let left = max(1, shown - games.analysed)
        return "\(left) more \(TrainText.plural(left, "game")) and we can tell you what keeps costing you points"
    }

    static func bulletOffer(_ profile: WeaknessProfile) -> String? {
        profile.offers.includeBullet.map {
            "You have \($0.bulletGames) bullet \(TrainText.plural($0.bulletGames, "game")) from the last \(profile.scope.months) months. Include them?"
        }
    }

    // MARK: Building

    static func computingTitle(_ profile: WeaknessProfile) -> String {
        let target = profile.progress?.target ?? shown
        return profile.games.inScope > target ? "Analysing your \(target) newest games" : "Analysing \(target) \(TrainText.plural(target, "game"))"
    }

    static func computingNote(_ profile: WeaknessProfile) -> String? {
        (profile.progress?.target ?? 0) > shown ? "Your profile appears after the first 20; the rest keep improving it." : nil
    }

    static func eta(_ seconds: Int?) -> String {
        guard let seconds else { return "Working…" }
        if seconds < 90 { return "about a minute left" }
        if seconds < 5400 { return "about \(Int((Double(seconds) / 60).rounded())) minutes left" }
        let hours = Int((Double(seconds) / 3600).rounded())
        return "about \(hours) \(TrainText.plural(hours, "hour")) left"
    }

    static func step(_ state: WeaknessProfile.Progress.Step.State) -> String {
        switch state {
        case .done: "done"
        case .run: "in progress"
        case .wait, .unknown: "waiting"
        }
    }

    /// What VoiceOver says at the quarters only.
    static func announcement(from old: Int?, to new: Int) -> String? {
        let quarter = new / 25 * 25
        guard quarter > 0, quarter > (old ?? 0) / 25 * 25 else { return nil }
        return quarter >= 100 ? "Your profile is ready" : "Profile \(quarter)% built"
    }

    // MARK: Ready

    static func updating(_ updating: WeaknessProfile.Updating) -> String {
        updating.newGames > 0 ? "Updating with \(updating.newGames) new \(TrainText.plural(updating.newGames, "game"))…" : "Updating…"
    }

    static func listLabel(_ profile: WeaknessProfile) -> String {
        let count = profile.top.count
        switch profile.listMode {
        case .mostFrequent: return "Most frequent in your games, by count · per 100 moves"
        case .versusBand where profile.band != nil: return "Top \(count) by points lost · per 100 moves vs \(profile.band?.label ?? "")"
        case .versusBand, .ownOnly, .unknown: return "Top \(count) by points lost · per 100 moves"
        }
    }

    static func number(_ value: Double) -> String { String(format: "%.1f", value) }

    /// Both bars of every row share one scale.
    static func scale(_ rows: [WeaknessProfile.Row]) -> Double {
        max(1, 1.15 * (rows.flatMap { [$0.you, $0.band ?? 0] }.max() ?? 0))
    }

    static func spoken(_ row: WeaknessProfile.Row, hasBand: Bool) -> String {
        let band = hasBand ? row.band.map { ", rating band \(number($0))" } ?? "" : ""
        return "\(row.rank). \(row.label). You \(number(row.you)) per 100 moves\(band). \(row.trendLabel)."
    }

    static func drill(_ row: WeaknessProfile.Row) -> String { row.inBank > 0 ? "Drill · \(row.inBank) in bank" : "Drill" }

    static func more(_ profile: WeaknessProfile) -> String? {
        guard !profile.more.isEmpty, profile.listMode != .mostFrequent else { return nil }
        let n = profile.more.count
        return "\(n) more \(TrainText.plural(n, "pattern")) found. All \(n + profile.top.count) have drills."
    }

    static func phase(_ row: WeaknessProfile.Breakdown.Phase.Row) -> String {
        guard let you = row.you else { return "Not enough moves yet" }
        return row.band.map { "You \(you) · band \($0)" } ?? "You \(you)"
    }

    static func opening(_ note: WeaknessProfile.Breakdown.Opening.Note?) -> String? {
        switch note {
        case .mostPlayed: "Most played"
        case .mostPointsLost: "Most points lost"
        case .bestScore: "Best score"
        case .unknown, nil: nil
        }
    }
}

/// What a drill will hold, before the server builds it (`packages/training/src/weakness/drill.ts`).
struct DrillPreview: Hashable {
    static let sizes = [10, 20]

    var own: Int
    var puzzles: Int
    var mixes: Bool
    /// "6 from your games + 4 matched Lichess puzzles near 1512"
    var line: String
    /// Why the choice of puzzles is not open.
    var lock: String?
    /// The choice as it is shown.
    var isMixOn: Bool { mixes }

    var total: Int { own + puzzles }
    var button: String { "Start drill · \(total) \(TrainText.plural(total, "position")) · ~\(max(1, Int((Double(total) * 0.5).rounded()))) min" }

    init(_ row: WeaknessProfile.Row, size: Int, mix: Bool, rating: Int?) {
        mixes = row.matchable && (mix || row.inBank == 0)
        own = mixes ? min(Int((Double(size) * 0.6).rounded()), row.inBank) : min(row.inBank, size)
        puzzles = mixes ? size - own : 0
        let near = rating.map { "near \($0)" } ?? "at your level"
        line =
            if own + puzzles == 0 {
                "No positions to drill yet. They’re added as your games are reviewed."
            } else if !mixes {
                "\(own) from your games only (\(row.inBank) in your bank)"
            } else if own == 0 {
                "\(puzzles) matched Lichess \(TrainText.plural(puzzles, "puzzle")) \(near)"
            } else {
                "\(own) from your games + \(puzzles) matched Lichess \(TrainText.plural(puzzles, "puzzle")) \(near)"
            }
        lock =
            if row.pattern == "rc:timePressure" {
                "Matched puzzles have no clock, so this drill uses your own positions only"
            } else if !row.matchable {
                "No matching puzzles for this pattern"
            } else if row.inBank == 0 {
                "None of your \(row.noun.map { "\($0) " } ?? "")positions are in your bank; this drill uses matched puzzles"
            } else { nil }
    }
}
