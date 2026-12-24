import Foundation
import Observation
import RCChess
import RCData
import RCDesign

/// The walk through the key moments: guess the better move, see the answer, keep the position.
@MainActor @Observable
final class MomentWalk {
    let ref: String
    let moments: [ReviewMoment]
    private(set) var index: Int
    private(set) var run: MomentRun
    /// The plan the person has in mind, for the moment on the board.
    private(set) var plan: PlanIntent?
    /// Per ply: is it in the Mistake Bank?
    private(set) var inBank: [Int: Bool]
    private(set) var changingBank: Set<Int> = []
    private(set) var isFinishing = false
    var toast: RCToast?

    private let line: GameLine
    private let services: AppServices
    private let clock: any Clock<Duration>
    private let onSettled: @MainActor (_ ply: Int, MomentRun.Result, _ attempts: Int) -> Void
    private var results: [Int: MomentRun.Result]
    private var events: [ReviewProgressEvent] = []
    private var flush: Task<Void, Never>?
    private var bankWrites: [Task<Void, Never>] = []

    /// Tries are counted up to here.
    static let maxAttempts = 50

    init(
        _ review: GameReview, in line: GameLine, at index: Int, services: AppServices, clock: any Clock<Duration> = ContinuousClock(),
        onSettled: @escaping @MainActor (Int, MomentRun.Result, Int) -> Void = { _, _, _ in }
    ) {
        ref = review.ref
        self.line = line
        self.services = services
        self.clock = clock
        self.onSettled = onSettled
        let moments = (review.review?.moments ?? []).filter { KeyMoment($0) != nil }
        self.moments = moments
        let results = Dictionary(moments.compactMap { m in MomentRun.Result(m.result).map { (m.ply, $0) } }, uniquingKeysWith: { a, _ in a })
        self.results = results
        inBank = Dictionary(moments.map { ($0.ply, $0.inBank) }, uniquingKeysWith: { a, _ in a })
        let start = min(max(index, 0), moments.count - 1)
        self.index = start
        run = Self.run(moments[start], line, results)
        record(.viewed)
    }

    private static func run(_ moment: ReviewMoment, _ line: GameLine, _ results: [Int: MomentRun.Result]) -> MomentRun {
        // `init` keeps only moments that have a `KeyMoment`.
        MomentRun(KeyMoment(moment)!, in: line, result: results[moment.ply])
    }

    var moment: ReviewMoment { moments[index] }
    var isLast: Bool { index == moments.count - 1 }
    var header: String { run.header(index: index, of: moments.count) }
    /// The Mistake Bank can be off for everybody.
    var showsBank: Bool { services.session.flag("train") }

    // MARK: Actions

    func go(to next: Int) {
        guard moments.indices.contains(next), next != index else { return }
        index = next
        plan = nil
        run = Self.run(moments[next], line, results)
        record(.viewed)
    }

    func play(_ move: UCIMove) {
        guard run.play(move) else { return }
        let isRight = !run.isAsking
        record(.attempt, uci: move.uci, correct: isRight)
        services.haptics.play(isRight ? .answerCorrect : .answerWrong)
        if isRight {
            services.sounds.play(move.promotion == nil ? .move : .promote)
            settle()
        }
    }

    func pick(_ intent: PlanIntent) {
        guard run.isAsking else { return }
        services.haptics.play(.select)
        if plan == intent { return plan = nil }
        plan = intent
        record(.planPicked, chip: intent)
    }

    func reveal() {
        guard run.isAsking else { return }
        run.reveal()
        record(.revealed)
        settle()
    }

    func showLine(atOnce: Bool) {
        guard !run.isAsking else { return }
        run.showLine(atOnce: atOnce)
        record(.showLine)
    }

    func advance() {
        run.advance()
        services.sounds.play(.move, gain: 0.7)
    }

    private func settle() {
        guard let result = run.result, results[moment.ply] == nil else { return }
        results[moment.ply] = result
        let attempts = run.wrongTries + (result == .revealed ? 0 : 1)
        onSettled(moment.ply, result, min(attempts, Self.maxAttempts))
    }

    /// The person has an answer for the moment on the screen, now or from an earlier visit.
    func isAnswered(_ index: Int) -> Bool { moments.indices.contains(index) && results[moments[index].ply] != nil }

    // MARK: The Mistake Bank

    func setInBank(_ isIn: Bool) {
        let ply = moment.ply
        guard inBank[ply] != isIn, !changingBank.contains(ply) else { return }
        change(ply, to: isIn, isUndo: false)
    }

    private func change(_ ply: Int, to isIn: Bool, isUndo: Bool) {
        inBank[ply] = isIn
        changingBank.insert(ply)
        let write = Task {
            defer { changingBank.remove(ply) }
            do throws(APIError) {
                let answer = try await services.api.value(.setMomentInBank(ref, ply: ply, isIn))
                inBank[ply] = answer.inBank
                if !isUndo { toast = Self.toast(answer) { self.change(ply, to: true, isUndo: true) } }
            } catch {
                inBank[ply] = !isIn
                toast = RCToast(
                    error.reason == "not_bankable" || error.code == .conflict
                        ? "This position can’t be added to your Mistake Bank" : "Couldn’t update your Mistake Bank", kind: .error)
            }
        }
        bankWrites.append(write)
    }

    private static func toast(_ answer: MomentBanked, undo: @escaping @MainActor @Sendable () -> Void) -> RCToast {
        guard answer.inBank else { return .undo("Removed from Mistake Bank", run: undo) }
        let due = answer.card.map { " · next review \(dayInSentence($0.dueLabel))" } ?? ""
        return RCToast("Added to Mistake Bank\(due)", kind: .success)
    }

    /// "Tomorrow" is lower case inside a sentence; "Monday" and "Dec 27" stay.
    nonisolated static func dayInSentence(_ label: String) -> String {
        ["Today", "Tomorrow", "Now", "In "].contains(where: label.hasPrefix) ? label.prefix(1).lowercased() + label.dropFirst() : label
    }

    // MARK: Telling the server

    private func record(_ type: ReviewProgressEvent.Kind, uci: String? = nil, correct: Bool? = nil, chip: PlanIntent? = nil) {
        events.append(ReviewProgressEvent(type, ply: moments[index].ply, at: services.clock.now, uci: uci, correct: correct, chip: chip))
        flush?.cancel()
        flush = Task { [weak self, clock] in
            try? await clock.sleep(for: .seconds(1))
            if !Task.isCancelled { await self?.send() }
        }
    }

    /// The screen goes away, or the app does.
    func flushSoon() {
        flush?.cancel()
        Task { await send() }
    }

    /// The writes are kept on the device until the server has them.
    private func send() async {
        while let write = nextWrite() { try? await services.writes.enqueue(write) }
    }

    private func nextWrite() -> QueuedWrite? {
        guard !events.isEmpty else { return nil }
        let batch = Array(events.prefix(50))
        events.removeFirst(batch.count)
        let update = ReviewProgressUpdate(momentIndex: min(index, 3), events: batch)
        return try? QueuedWrite(id: "review/\(ref)/\(UUID().uuidString)", .saveReviewProgress(ref, update), at: services.clock.now)
    }

    /// "Finish Review": the answers first, then the end of the walk, so that the page after it counts them. It never holds
    /// the person for long: what cannot be sent now is sent later.
    func finish() async {
        guard !isFinishing else { return }
        isFinishing = true
        defer { isFinishing = false }
        flush?.cancel()
        await send()
        for write in bankWrites { await write.value }
        guard let end = try? QueuedWrite(id: "review/\(ref)/complete", .completeReview(ref), at: services.clock.now) else { return }
        _ = try? await services.writes.deliver(end, within: .seconds(8))
    }
}
