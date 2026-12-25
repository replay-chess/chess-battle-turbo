import Foundation
import RCChess
import RCData

/// One opening line played from memory, and what became of its result (docs/native/analysis/09 §5.10).
@MainActor @Observable
final class DrillModel {
    enum Save: Equatable {
        /// Not a member: nothing is sent.
        case needsMembership(Visitor)
        /// A member for whom lessons are switched off, or a line the server does not take.
        case notKept
        case saving
        case saved(due: String)
        case failed
        /// On the device, sent later.
        case waiting
    }

    /// The server's limits.
    private static let mostMistakes = 50, mostHints = 20, longest = 3_600_000

    private(set) var opening: OpeningPage?
    private(set) var run: OpeningRun?
    private(set) var save: Save?
    /// Grows with each run, so that timers of an old one stop.
    private(set) var number = 0
    private var attempt = UUID()
    private let services: AppServices

    init(_ services: AppServices) { self.services = services }

    var line: OpeningLine? { run?.line }
    /// A line of three moves teaches nothing.
    var isTooShort: Bool { opening != nil && run == nil }

    /// The copy on the device comes first, then the server's. A drill that is under way goes on with the line it has.
    func start(_ opening: OpeningPage) {
        guard self.opening != opening, !isUnderWay else { return }
        self.opening = opening
        guard let line = Self.line(opening) else { return run = nil }
        if line != self.line { begin(line) }
    }

    private var isUnderWay: Bool { run.map { $0.ply > 0 || $0.mistakes > 0 || $0.hintsUsed > 0 } ?? false }

    func restart() {
        guard let line else { return }
        begin(line)
    }

    private func begin(_ line: OpeningLine) {
        attempt = UUID()
        save = nil
        number += 1
        run = OpeningRun(line, at: now)
        services.sounds.prepare()
        capture("opening_drill_started")
    }

    static func line(_ opening: OpeningPage) -> OpeningLine? {
        let intro = (EcoFamily(opening.family) ?? EcoFamily(eco: opening.eco))?.intro ?? ""
        return OpeningLine(
            name: opening.name, startFEN: FEN.initial, moves: opening.plies.uci, ideas: opening.ideas, intro: intro,
            side: opening.userColor)
    }

    private var now: Milliseconds { Milliseconds(services.clock.nowMs) }

    // MARK: Playing

    func play(_ uci: String) {
        guard let verdict = run?.play(uci, at: now) else { return }
        if verdict.isRight {
            sound()
            if run?.isComplete == true { finish() }
        } else {
            services.sounds.play(.illegal)
            services.haptics.play(.answerWrong)
        }
    }

    func showMove() {
        run?.showMove()
        services.haptics.play(.select)
    }

    /// Takes a wrong move back or plays the reply, when its time has come.
    func advance() {
        let ply = run?.ply
        run?.advance(at: now)
        guard run?.ply != ply else { return }
        sound()
        if run?.isComplete == true { finish() }
    }

    private func sound() {
        guard let run, run.ply > 0 else { return }
        let san = run.line.moves[run.ply - 1].san
        services.sounds.play(.of(san: san))
        services.haptics.play(.of(san: san))
    }

    // MARK: The end

    private func finish() {
        services.haptics.play(.achievement)
        guard let result = run?.result else { return }
        capture(
            "opening_drill_completed",
            ["mistakes": .int(Int64(result.mistakes)), "hints": .int(Int64(result.hintsUsed)), "time_ms": .int(Int64(result.time))])
        let access = LearnAccess(session: services.session)
        guard access.visitor == .member else {
            capture("learn_paywall_hit", ["surface": "drill_save", "visitor": .string(access.visitor.rawValue)])
            return save = .needsMembership(access.visitor)
        }
        guard access.showsPractice else { return save = .notKept }
        Task { await send(result) }
    }

    func retry() async {
        guard let result = run?.result else { return }
        await send(result)
    }

    private func send(_ result: OpeningRun.Result) async {
        guard let slug = opening?.slug else { return }
        let body = DrillResult(
            clientAttemptId: attempt, mistakes: min(result.mistakes, Self.mostMistakes), hintsUsed: min(result.hintsUsed, Self.mostHints),
            timeMs: min(result.time, Self.longest), reviewedAt: services.clock.now)
        let number = number
        save = .saving
        let answer: QueuedWriteResult?
        do {
            let write = try QueuedWrite(id: "drill/\(body.clientAttemptId)", .saveDrill(slug, body), at: services.clock.now)
            let later = services.writes.results()
            answer = try await services.writes.deliver(write)
            if answer == nil, number == self.number { follow(later, write.id, number) }
        } catch {
            if number == self.number { save = .failed }
            return
        }
        guard number == self.number else { return }
        save = answer.map(Self.outcome) ?? unsent
    }

    /// Without an answer the result waits on the device: for a connection, or for a person whose membership has ended.
    private var unsent: Save {
        let visitor = Visitor(services.session)
        return visitor == .member ? .waiting : .needsMembership(visitor)
    }

    /// The device has the result. When the server takes it while the person still looks, the words change.
    private func follow(_ results: AsyncStream<QueuedWriteResult>, _ id: String, _ number: Int) {
        Task { [weak self] in
            for await result in results {
                switch result {
                case .sent(id, _), .refused(id, _):
                    if let self, self.number == number { self.save = Self.outcome(result) }
                    return
                default: if self == nil { return }
                }
            }
        }
    }

    static func outcome(_ result: QueuedWriteResult) -> Save {
        switch result {
        case .sent(_, let data): .saved(due: (try? data.decode(DrillSaved.self))?.card.dueLabel ?? "")
        case .refused(_, let error): error.code == .notFound ? .notKept : .failed
        }
    }

    private func capture(_ event: String, _ more: [String: JSONValue] = [:]) {
        services.analytics.capture(event, more.merging(["opening": .string(opening?.slug ?? "")]) { a, _ in a })
    }

    // MARK: Words

    /// Once the line is complete.
    var closing: String? {
        guard run?.isComplete == true else { return nil }
        switch save {
        case .needsMembership(.lapsed): return "Line complete. Renew your membership to get this line back tomorrow."
        case .needsMembership: return "Line complete. Members get this line back tomorrow, before they forget it."
        case .saved(let due): return "Line complete. In your review queue\(due.isEmpty ? "" : " · \(due)")."
        case .failed: return "Line complete. We couldn’t save it to your queue."
        case .waiting: return "Line complete. Saved on this device. It goes to your review queue when you’re back online."
        case .saving, .notKept, nil: return "Line complete."
        }
    }

    /// The coach's line under the board: the reason a move was wrong, else what the last move is for.
    var words: String {
        guard let run else { return "" }
        return (run.notice ?? run.idea).curly
    }

    /// "Play White’s moves from memory. Black replies by itself. A wrong move slides back."
    var instruction: String {
        guard let side = line?.side else { return "" }
        return "Play \(side.name)’s moves from memory. \(side.opposite.name) replies by itself. A wrong move slides back."
    }

    /// "Drill the Italian"
    var title: String { "Drill the \(line?.shortName ?? opening?.name ?? "Line")" }
}
