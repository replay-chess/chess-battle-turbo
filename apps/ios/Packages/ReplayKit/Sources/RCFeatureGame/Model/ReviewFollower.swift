import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// What is known about the analysis of one game.
struct ReviewFacts: Hashable, Sendable {
    var status = AnalysisStatus.none
    var gradedPlies = 0
    var totalPlies = 0
    var etaSec: Int?
    var isRetryable = false
    var review: ReviewStatus.Review?
    var comparison: LegendSummary?

    init(_ status: AnalysisStatus, etaSec: Int? = nil, totalPlies: Int = 0, comparison: LegendSummary? = nil) {
        self.status = status
        self.etaSec = etaSec
        self.totalPlies = totalPlies
        self.comparison = comparison
    }

    init(_ answer: ReviewStatus) {
        status = answer.analysis.status
        gradedPlies = answer.analysis.gradedPlies
        totalPlies = answer.analysis.totalPlies
        etaSec = answer.analysis.etaSec
        isRetryable = answer.analysis.retryable
        review = answer.review
        comparison = answer.comparison
    }

    /// The coach's first line comes from a template; its own text follows within seconds.
    var waitsForText: Bool { status == .done && review?.coachLine != nil && review?.coachLineVerified != true }
}

/// What the game-over card says about the review (docs/native/analysis/05 §"Game over").
struct GameOverModel: Hashable {
    enum Primary: Hashable {
        /// "Analysing · 64%": nothing to open yet.
        case analysing(percent: Int)
        case coach, open
    }

    enum Accuracy: Hashable {
        case analysing(String, share: Double)
        case done(String)
        case paused(String)
    }

    /// Shorter games are not analysed.
    static let minimumPlies = 6
    /// How long after the end a missing status still means that the analysis is on its way.
    static let fresh: Milliseconds = 60_000

    var primary: Primary?
    var accuracy: Accuracy?
    var coachLine: String?
    var coachLineVerified = false

    init(_ facts: ReviewFacts?, plies: Int, isFresh: Bool) {
        switch facts?.status ?? .none {
        case .queued: wait(0, Self.queued(facts?.etaSec))
        case .running:
            let graded = facts?.gradedPlies ?? 0, total = facts?.totalPlies ?? 0
            let moves = (total + 1) / 2
            wait(Self.percent(graded, of: total), "Analysing · move \(min(moves, max(total > 0 ? 1 : 0, (graded + 1) / 2))) of \(moves)")
        case .done:
            primary = .coach
            if let review = facts?.review {
                accuracy = .done(Self.headline(review))
                coachLine = review.coachLine.map { String($0.prefix(160)) }
                coachLineVerified = review.ready && review.coachLineVerified == true
            }
        case .failed:
            primary = .open
            accuracy = .paused(facts?.isRetryable == true ? "Review paused · retrying" : "Review paused")
        case .skipped: break
        case .none, .unknown:
            guard plies >= Self.minimumPlies else { return }
            if isFresh { wait(0, Self.queued(nil)) } else { primary = .open }
        }
    }

    private mutating func wait(_ percent: Int, _ line: String) {
        primary = .analysing(percent: percent)
        accuracy = .analysing(line, share: Double(percent) / 100)
    }

    /// Never 100 before the analysis is done.
    static func percent(_ graded: Int, of total: Int) -> Int { total <= 0 ? 0 : max(0, min(99, graded * 100 / total)) }

    static func queued(_ seconds: Int?) -> String {
        guard let seconds else { return "Waiting for the engine" }
        return "Waiting for the engine · about " + (seconds < 60 ? "\(max(1, seconds)) s" : "\(Int((Double(seconds) / 60).rounded())) min")
    }

    static func headline(_ review: ReviewStatus.Review) -> String {
        let count = review.momentsCount
        let tail = review.isClean || count == 0 ? "Clean game" : "\(count) \(count == 1 ? "moment" : "moments") to learn from"
        return review.accuracy.map { "Accuracy \($0) · \(tail)" } ?? tail
    }

    static func button(_ primary: Primary, hasCoach: Bool) -> String {
        switch primary {
        case .analysing(let percent): "Analysing · \(percent)%"
        case .coach: hasCoach ? "See What the Coach Thinks" : "See Your Review"
        case .open: "Open Review"
        }
    }
}

/// Follows the analysis of one finished game: the socket tells about progress, and reads fill in what it missed.
@MainActor
@Observable
final class ReviewFollower {
    private(set) var facts: ReviewFacts?
    @ObservationIgnored private let ref: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private var lastNews = ContinuousClock.now

    init(ref: String, services: AppServices) {
        self.ref = ref
        self.services = services
    }

    /// The first word on it: `game:result` of a live game, or the answer to the end of a computer game.
    func seed(_ first: ReviewFacts) {
        if facts == nil || facts?.status == AnalysisStatus.none {
            facts = first
        } else if facts?.comparison == nil {
            facts?.comparison = first.comparison
        }
    }

    /// Until the review is ready and its text is written, or the task ends. `isExpected`: the game is long enough and just
    /// ended, so an analysis comes.
    func follow(isExpected: Bool) async {
        let hold = services.realtime.hold(.review)
        defer { hold.release() }
        let events = services.realtime.events("analysis:queued", "analysis:progress", "analysis:done", "analysis:failed", "review:text_ready")
        let news = Task { [weak self] in
            for await event in events { await self?.heard(event) }
        }
        defer { news.cancel() }
        await load()
        var waits = [2, 4, 8].makeIterator()
        while !Task.isCancelled, isWaiting(isExpected) {
            try? await Task.sleep(for: .seconds(waits.next() ?? 15))
            // While the socket brings news, reads are not needed.
            if services.realtime.status == .live, facts?.status.isOpen == true, .now - lastNews < .seconds(20) { continue }
            await load()
        }
        for wait in [8, 12] where !Task.isCancelled && facts?.waitsForText == true {
            try? await Task.sleep(for: .seconds(wait))
            await load()
        }
    }

    private func isWaiting(_ isExpected: Bool) -> Bool {
        guard let facts else { return true }
        return facts.status.isOpen || (facts.status == .failed && facts.isRetryable) || (facts.status == .none && isExpected)
    }

    private func load() async {
        guard !Task.isCancelled, let answer = try? await services.api.value(.reviewStatus(ref)), !Task.isCancelled else { return }
        var fresh = ReviewFacts(answer)
        // An answer from before the end was saved knows less than what the card already shows.
        if fresh.status == .none, let known = facts?.status, known != .none { return }
        fresh.comparison = fresh.comparison ?? facts?.comparison
        if facts != fresh { facts = fresh }
    }

    private func heard(_ event: RealtimeEvent) async {
        guard event.payload["gameRef"]?.stringValue == ref else { return }
        lastNews = .now
        guard event.name == "analysis:progress", let graded = event.payload["gradedPlies"]?.intValue,
            let total = event.payload["totalPlies"]?.intValue, facts?.status != .done
        else { return await load() }
        if facts == nil { facts = ReviewFacts(.running) }
        facts?.status = .running
        facts?.gradedPlies = graded
        facts?.totalPlies = total
    }
}
