import RCData
import RCDesign

/// The words of the hub (`apps/web/components/train/hub/model.ts`).
enum HubText {
    static func streak(_ today: TrainToday) -> String {
        today.streak.current > 0 ? "\(today.streak.current)-day streak" : "No streak yet"
    }

    /// "12 min today"; between midnight and the start of the new day "12 min · Wednesday’s plan".
    static func minutes(_ today: TrainToday) -> String {
        let label = today.weekdayLabel
        return label.hasSuffix("plan") ? "\(today.plannedMinutes) min · \(label)" : "\(today.plannedMinutes) min today"
    }

    static func isDone(_ plan: TrainToday.Plan) -> Bool { plan.total > 0 && plan.done >= plan.total }
    static func planTitle(_ plan: TrainToday.Plan) -> String { isDone(plan) ? "Done for today" : "Today’s plan" }

    static func tag(_ step: TrainToday.Step, at index: Int) -> (text: String, tone: RCTone) {
        switch step.status {
        case .due: ("Due now", .warn)
        case .done: ("Done", .good)
        case .next, .unknown: ("Step \(index + 1)", .neutral)
        }
    }

    static func icon(_ kind: TrainToday.Step.Kind) -> RCIcon {
        switch kind {
        case .bank: .mistakeBank
        case .puzzles: .puzzles
        case .lesson, .review: .tabLearn
        case .import: .download
        case .unknown: .forward
        }
    }

    /// "Step 1 of 2, due now: Review 3 due mistakes, Mistake Bank, about 2 minutes"
    static func spoken(_ step: TrainToday.Step, at index: Int, of count: Int) -> String {
        let state =
            switch step.status {
            case .due: "due now"
            case .done: "done"
            case .next, .unknown: "up next"
            }
        let parts = step.subtitle.components(separatedBy: " · ").filter { !$0.hasPrefix("~") }
        let time = "about \(step.estMin) \(TrainText.plural(step.estMin, "minute"))"
        return "Step \(index + 1) of \(count), \(state): \(([step.title] + parts + [time]).joined(separator: ", "))"
    }

    /// Under the plan when nothing is due.
    static func waiting(_ today: TrainToday) -> String? {
        guard today.state == .nothingDue else { return nil }
        if let line = today.due.waitingLine { return line }
        guard let next = today.nextBatch else { return nil }
        let what = next.count == 1 ? "Next 1 review arrives" : "Next \(next.count) reviews arrive"
        return "\(what) \(next.whenLabel ?? "at \(next.atLabel)")."
    }

    // MARK: All training

    static func bank(_ bank: TrainToday.AllTraining.Bank) -> String {
        guard bank.total > 0 else { return "Mistakes from your games land here" }
        return "\(bank.due) due · \(bank.total) \(TrainText.plural(bank.total, "position")) from your games"
    }

    static func puzzles(_ puzzles: TrainToday.AllTraining.Puzzles) -> String {
        guard !puzzles.themes.isEmpty else { return "Pick a theme and start" }
        return puzzles.themes.prefix(3).map { "\($0.label) \($0.pct.map { "\($0)%" } ?? "New")" }.joined(separator: " · ")
    }

    static func weakness(_ weakness: TrainToday.AllTraining.Weakness) -> String { "\(weakness.label) · \(weakness.inBank) in your bank" }

    static func lessons(_ rows: [TrainToday.LessonRow]) -> String {
        rows.map { "\($0.legendShort) \($0.done) of \($0.total)" }.joined(separator: " · ")
    }

    static func openings(_ lines: TrainToday.OpeningLines) -> String {
        if lines.due > 0 { return "\(lines.due) due" }
        return lines.nextDueLabel.map { "Next due \($0)" } ?? "\(lines.total) \(TrainText.plural(lines.total, "line")) saved"
    }
}
