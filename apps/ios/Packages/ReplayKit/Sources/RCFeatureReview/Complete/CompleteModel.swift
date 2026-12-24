import Observation
import RCData
import RCDesign

/// The words and numbers of RV5 (`apps/web/features/review/complete/copy.ts`).
struct CompleteText: Equatable {
    enum State: Equatable { case clean, noMoments, partial, done }
    enum Primary: Equatable { case drill(Int), home, playAgain }
    struct Tile: Equatable {
        var label: String
        var value: String
    }

    var state: State
    var title: String
    var lead: String
    var tiles: [Tile]
    var primary: Primary
    /// The first moment without an answer, and how many there are.
    var open: (index: Int, count: Int)?
    var footnote: String?

    static func == (a: Self, b: Self) -> Bool {
        a.state == b.state && a.title == b.title && a.lead == b.lead && a.tiles == b.tiles && a.primary == b.primary && a.footnote == b.footnote
            && a.open?.index == b.open?.index && a.open?.count == b.open?.count
    }

    init(_ page: ReviewCompletePage) {
        let count = page.moments.count
        state = page.isClean ? .clean : count == 0 ? .noMoments : page.partial || page.reviewed < count ? .partial : .done
        let nothing = "Nothing big to fix in this one."
        let accuracy = Tile(label: "Accuracy", value: page.accuracy.map(String.init) ?? "—")

        // The Mistake Bank can be off: then the server sends none of its fields.
        var bank = "."
        if let added = page.added {
            bank = added == 0 ? " · nothing added to your Mistake Bank." : " · \(added) added to your Mistake Bank."
            if added > 0, let due = page.nextDueLabel { bank += " The first one comes back \(MomentWalk.dayInSentence(due))." }
        }

        switch state {
        case .clean:
            title = "Clean game"
            let best = page.bestDecision ?? nothing
            lead = page.added == nil ? best : "Nothing went into your Mistake Bank. \(best)"
            let brilliant = Tile(label: "Brilliant", value: "\(page.brilliant)")
            if page.added != nil {
                tiles = [accuracy, Tile(label: "To drill", value: "0"), brilliant]
            } else {
                tiles = [accuracy, brilliant] + (page.bestThisMonth ? [Tile(label: "Best this month", value: "✓")] : [])
            }
            if page.bestThisMonth, let accuracy = page.accuracy { footnote = "Accuracy \(accuracy) is your best this month." }
        case .noMoments:
            title = "No turning points in this game."
            lead = nothing
            tiles = [accuracy] + page.standouts.prefix(1).map { Tile(label: "Best move", value: $0.moveLabel + $0.san) }
        case .partial, .done:
            title = "Review complete"
            lead = (state == .partial ? "\(page.reviewed) of \(counted(count, "moment"))" : counted(count, "moment")) + " reviewed" + bank
            let moments = Tile(label: "Moments", value: "\(count)")
            tiles = page.added.map { [accuracy, Tile(label: "To drill", value: "\($0)"), moments] }
                ?? [accuracy, moments, Tile(label: "Found", value: "\(page.found)")]
        }

        let isWalk = state == .partial || state == .done
        if isWalk, let added = page.added, added > 0, page.drillHref != nil {
            primary = .drill(added)
        } else if isWalk, page.added == 0 {
            primary = .home
        } else {
            primary = .playAgain
        }
        let unanswered = page.moments.indices.filter { page.moments[$0].result == nil }
        if state == .partial, let first = unanswered.first { open = (first, unanswered.count) }
    }

    /// "Drill These 3 Mistakes · ~2 min": forty seconds for each.
    static func primary(_ primary: Primary) -> String {
        switch primary {
        case .drill(let count):
            "\(count == 1 ? "Drill This Mistake" : "Drill These \(count) Mistakes") · ~\(max(1, (count * 40 + 59) / 60)) min"
        case .home: "Back to Home"
        case .playAgain: "Play Again"
        }
    }

    static func finishRow(_ count: Int) -> String { count == 1 ? "Finish the Last Moment" : "Finish the Last \(count) Moments" }

    static func played(_ moment: ReviewCompletePage.Moment) -> String {
        "You played \(moment.moveLabel)\(moment.playedSan) · best was \(moment.bestSan)"
    }

    static func result(_ moment: ReviewCompletePage.Moment) -> String {
        let tail =
            switch moment.result {
            case .found: "you found it"
            case .foundRetry: "you found it on retry"
            case .revealed: "you saw the answer"
            case nil, .unknown: "not reviewed yet"
            }
        return "\(moment.judgement.judgement?.label ?? "Move") · \(tail)"
    }
}

@MainActor @Observable
final class CompleteModel {
    enum Phase: Equatable {
        case loading
        case ready(ReviewCompletePage)
        /// The analysis has to finish first: the review shows how far it is.
        case notDone
        case missing
        case locked(PaywallReason)
        case failed(APIError)
    }

    private(set) var phase = Phase.loading
    private let ref: String
    private let api: any APIClientProtocol

    init(ref: String, api: any APIClientProtocol) {
        self.ref = ref
        self.api = api
    }

    /// Also when the screen comes back: the drill and the bank change it.
    func load() async {
        do {
            phase = .ready(try await api.value(.reviewCompletePage(ref).reloading()))
        } catch {
            if case .ready = phase { return }
            if error.code == .cancelled { return }
            if let reason = error.paywallReason { return phase = .locked(reason) }
            switch error.code {
            case .conflict: phase = .notDone
            case .notFound, .forbidden: phase = .missing
            default: phase = .failed(error)
            }
        }
    }
}
