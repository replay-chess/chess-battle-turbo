import Foundation
import RCChess
import RCData

/// The words of the review screen (`apps/web/features/review/copy.ts`).
enum ReviewCopy {
    static let analysingNote =
        "You can step through the moves already. Badges and the coach appear as each move is graded, usually within half a minute."
    static let queuedNote = "You can step through the moves already. Badges and the coach appear as each move is graded."
    static let tooShort = "This game is too short to review."
    static let failedForGood = "We couldn’t analyse this game. Your moves are still here."
    static let noMoments = "No turning points to review in this game."
    static let writingText = "The coach is writing…"
    static let cannotStart = "Couldn’t start the analysis. Try again."
    static let retryFailed = "Retry failed. Try again in a minute."
    static let stale = "Couldn’t refresh the review. Your progress is saved."

    static func title(_ opponent: String) -> String { "Review · vs \(opponent)" }

    /// "Waiting for the engine · about 20 s"
    static func queued(etaSec: Int?) -> String {
        guard let eta = etaSec, eta >= 0 else { return "Waiting for the engine" }
        return "Waiting for the engine · about " + (eta < 60 ? "\(max(1, eta)) s" : "\(Int((Double(eta) / 60).rounded())) min")
    }

    static func running(_ progress: ReviewText.Progress) -> String { "Analysing · move \(progress.movesDone) of \(progress.moves)" }

    static func writing(_ step: ReviewModel.Writing) -> String {
        step.of > 0 ? "Finding your key moments · \(min(step.done, step.of)) of \(step.of)" : "Finding your key moments…"
    }

    /// "Stockfish 18 · depth 18 · on our server"
    static func engine(_ analysis: GameReview.Analysis?) -> String {
        [analysis?.engineLabel ?? "", analysis?.depthLabel ?? "", "on our server"].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func countdown(_ seconds: Int) -> String { seconds > 0 ? "Trying again in \(seconds) s." : "Trying again now." }

    /// "Accuracy 85 · opp 89"
    static func accuracy(you: Int?, opponent: Int?) -> String? {
        you.map { "Accuracy \($0)" + (opponent.map { " · opp \($0)" } ?? "") }
    }

    /// "Rapid 10+0 · C59 Two Knights · 0–1 resigned"
    static func meta(_ game: GameReview.Game) -> String {
        [game.tc.label, game.opening.map { "\($0.eco) \(shortOpening($0.name))" } ?? "", unbroken(game.endLabel)].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// "0-1 resigned" as "0–1 resigned", with a result that never breaks over two lines.
    static func unbroken(_ end: String) -> String { end.replacing(/(\d)[-–](\d)/) { "\($0.1)\u{2060}–\u{2060}\($0.2)" } }

    /// "Two Knights Defense: Main Line" → "Two Knights"
    static func shortOpening(_ name: String) -> String {
        let family = String(name.prefix { $0 != ":" }).trimmingCharacters(in: .whitespaces)
        for end in ["Defense", "Defence", "Opening", "System"] where family.lowercased().hasSuffix(" " + end.lowercased()) {
            return String(family.dropLast(end.count + 1))
        }
        return family
    }

    private static let clean = "No blunders, mistakes or misses. Nothing to drill from this one."
    private static let keptBalance = "You kept the balance; "

    /// The note of a clean game. After a loss it does not congratulate, and it does not repeat the coach.
    static func cleanNote(_ review: GameReview) -> String {
        let content = review.review
        let lost = review.game.result == (review.you == .white ? "0-1" : "1-0")
        guard lost else { return [clean, content?.bestDecision ?? ""].filter { !$0.isEmpty }.joined(separator: " ") }
        if content?.summary.contains(where: { $0.t.hasPrefix(keptBalance) }) == true { return clean }
        return "\(clean) \(keptBalance)the result came from elsewhere."
    }

    /// The label and the reason of a move without a grade.
    static func ungraded(_ stage: ReviewModel.Stage?) -> (label: String, reason: String?) {
        switch stage {
        case .queued, .running, .writing: ("Not graded yet.", "Still analysing this move.")
        case .failed: ("Not graded.", "The engine did not reach this move.")
        case .skipped, .notReviewed, .done, nil: ("Not graded.", nil)
        }
    }

    static func startReview(_ count: Int) -> String { "Start Review · \(counted(count, "Moment"))" }

    /// `replaychess-<white>-vs-<black>-2026-12-23.pgn`
    static func pgnName(_ review: GameReview) -> String {
        func slug(_ name: String) -> String {
            let clean = name.lowercased().map { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") ? $0 : "-" }
            return String(clean).split(separator: "-").joined(separator: "-").prefix(40).description
        }
        let day = review.game.playedAt.formatted(.iso8601.year().month().day())
        return "replaychess-\(slug(review.players.w.name))-vs-\(slug(review.players.b.name))-\(day).pgn"
    }
}

/// The verified mark is for text that a model wrote and the checker proved, never for the template.
func isVerified(_ sentences: [ReviewSentence], _ status: GameReview.Content.TextStatus) -> Bool {
    (status == .ready || status == .fallback) && !sentences.isEmpty && sentences.allSatisfy(\.v)
}
