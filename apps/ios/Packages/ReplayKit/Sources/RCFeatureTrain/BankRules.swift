import Foundation
import RCData

/// The three filters of the bank.
struct BankFilter: Hashable {
    var theme: String?
    var phase: GamePhase?
    var source: BankSource?

    var count: Int { [theme != nil, phase != nil, source != nil].count { $0 } }
    var isEmpty: Bool { count == 0 }

    func matches(_ row: BankRow) -> Bool {
        (theme == nil || row.theme.key == theme) && (phase == nil || row.phase == phase) && (source == nil || row.source == source)
    }

    /// For the create call; nil when there is none.
    var body: NewSession.Filter? { isEmpty ? nil : NewSession.Filter(theme: theme, phase: phase, source: source) }
}

/// The list rules of `apps/web/components/train/bank/model.ts`.
enum BankRules {
    struct Section: Equatable, Identifiable {
        var title: String?
        var rows: [BankRow]
        var id: String { title ?? "rows" }
    }

    enum Button: Equatable {
        case resume(ref: String, title: String)
        case start(filter: NewSession.Filter?, isPractice: Bool, title: String)

        var title: String {
            switch self {
            case .resume(_, let title), .start(_, _, let title): title
            }
        }
    }

    static func minutes(_ count: Int) -> Int { max(1, Int((0.75 * Double(count)).rounded())) }

    /// The head after rows that this phone has just taken out.
    static func without(_ removed: Set<String>, _ page: BankPage) -> BankPage {
        guard !removed.isEmpty else { return page }
        var page = page
        let gone = page.rows.filter { removed.contains($0.cardRef) }
        let due = gone.count { $0.isDue }
        page.rows.removeAll { removed.contains($0.cardRef) }
        page.counts.all = max(0, page.counts.all - gone.count)
        page.counts.dueRaw = max(0, page.counts.dueRaw - due)
        page.counts.due = min(page.counts.due, page.counts.dueRaw)
        if page.counts.all == 0 { page.state = .empty } else if page.counts.due == 0, page.state == .regular, due > 0 { page.state = .caughtUp }
        return page
    }

    static func sections(_ rows: [BankRow], tab: BankLink.View, counts: BankPage.Counts, isFiltered: Bool) -> [Section] {
        let due = rows.filter(\.isDue)
        let later = rows.filter { !$0.isDue }
        let raw = isFiltered ? due.count : max(counts.dueRaw, due.count)
        let today = min(raw, counts.due)
        let isCapped = raw > today
        let capped = "Due · \(raw) · \(today) today, \(raw - today) on later days"
        if tab == .due { return due.isEmpty ? [] : [Section(title: isCapped ? capped : nil, rows: due)] }
        return [
            due.isEmpty ? nil : Section(title: isCapped ? capped : "Due today · \(raw)", rows: due),
            later.isEmpty ? nil : Section(title: "Scheduled later · \(isFiltered ? later.count : max(later.count, counts.all - counts.dueRaw))", rows: later),
        ].compactMap { $0 }
    }

    /// The five cases of 07 §5.3.
    static func button(_ page: BankPage, pool: [BankRow], tab: BankLink.View, filter: BankFilter) -> Button? {
        let due = pool.filter(\.isDue)
        if filter.isEmpty, !due.isEmpty, let start = page.start {
            if start.kind == .resume, let ref = start.ref, let left = start.remaining, left > 0 {
                return .resume(ref: ref, title: "Continue Review · \(left) Left · ~\(minutes(left)) min")
            }
            if start.kind == .new, let n = start.n, n > 0 {
                return .start(filter: nil, isPractice: false, title: "Review \(n) Due · ~\(minutes(n)) min")
            }
        }
        let today = min(due.count, page.counts.due)
        if !filter.isEmpty, today > 0 {
            return .start(filter: filter.body, isPractice: false, title: "Review \(today) Due · ~\(minutes(today)) min")
        }
        let visible = tab == .due ? due.count : pool.count
        guard visible > 0 else { return nil }
        let why = due.isEmpty ? "Nothing Due" : "Cap Reached"
        // A session holds 20 at most.
        let count = min(visible, 20)
        return .start(filter: filter.body, isPractice: true, title: count == 1 ? "Drill This Position · \(why)" : "Drill These \(count) · \(why)")
    }
}

enum BankText {
    static func tags(_ page: BankPage) -> [(text: String, isInk: Bool)] {
        let counts = page.counts
        let due = counts.dueRaw > counts.due ? "\(counts.due) today · \(counts.dueRaw) due" : "\(counts.due) due today"
        var tags = [(due, counts.due > 0)]
        if page.state != .regular { tags.append(("\(counts.all) in bank", false)) }
        if let next = page.nextBatch { tags.append(("Next batch \(next.whenLabel ?? "at \(next.atLabel)")", false)) }
        return tags
    }

    static func played(_ row: BankRow) -> String { "You played \(row.playedSan)" }
    static func game(_ row: BankRow) -> String { "vs \(row.opponent) · \(row.playedAtLabel) · move \(row.moveNo)" }
    static func board(_ row: BankRow) -> String { "\(row.theme.label) position from your game vs \(row.opponent), move \(row.moveNo)" }
    static func when(_ row: BankRow) -> String { row.isDue ? "Due" : row.nextLabel ?? "" }

    static func spoken(_ row: BankRow) -> String {
        "\(row.theme.label), \(row.isDue ? "due" : row.nextLabel.map { "next \($0)" } ?? "scheduled"). \(played(row)), \(TrainText.grade(row.judgement).label). \(game(row)). Mastery \(row.mastery) of 5."
    }

    static func caughtUp(_ page: BankPage) -> String {
        let counts = page.counts
        let done = (counts.cap ?? 0) - counts.capRemaining
        var text = done > 0 ? "You reviewed today’s \(done) \(TrainText.plural(done, "position"))." : "Nothing is due today."
        if let next = page.nextBatch {
            text += " The next batch of \(next.count) arrives \(next.whenLabel ?? "at \(next.atLabel)")."
        } else if counts.dueRaw > counts.due {
            text += " \(counts.dueRaw - counts.due) more wait for tomorrow."
        }
        return text
    }

    static func show(_ count: Int?) -> String { count.map { "Show \($0) \(TrainText.plural($0, "Position"))" } ?? "Show Positions" }
    static let phases: [GamePhase: String] = [.opening: "Opening", .middlegame: "Middlegame", .endgame: "Endgame"]
}
