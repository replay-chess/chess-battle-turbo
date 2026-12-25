import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign

extension TrainItem: RepeatableItem {
    public var isScheduled: Bool { preview != nil }

    public func secondPass(itemId: String) -> TrainItem {
        var copy = self
        (copy.itemId, copy.pass) = (itemId, 2)
        (copy.preview, copy.previewAfterAgain) = (previewAfterAgain, nil)
        return copy
    }
}

/// What this phone knows about a session before the server does: the answers in order, for a session that is left and opened
/// again, also without a connection (07 §6.6).
struct SessionNote: Codable, Hashable {
    struct Step: Codable, Hashable {
        var itemId: String
        /// Nil: skipped.
        var grade: TrainGrade?
    }
    var ref: String
    var steps: [Step] = []

    private static let file = "training-sessions"

    @MainActor static func load(_ ref: String, _ services: AppServices) -> SessionNote {
        guard let person = services.session.me?.user.ref else { return SessionNote(ref: ref) }
        let all = services.files.read([SessionNote].self, file, of: person) ?? []
        return all.first { $0.ref == ref } ?? SessionNote(ref: ref)
    }

    /// The three newest sessions.
    @MainActor func save(_ services: AppServices) {
        guard let person = services.session.me?.user.ref else { return }
        var all = services.files.read([SessionNote].self, Self.file, of: person) ?? []
        all.removeAll { $0.ref == ref }
        all.insert(self, at: 0)
        try? services.files.write(Array(all.prefix(3)), Self.file, of: person)
    }

    /// The items with the second passes that the server has not heard of, and where to go on.
    func resume(_ session: TrainSession) -> (items: [TrainItem], index: Int) {
        var (items, next) = (session.items, session.resumeIndex)
        for step in steps {
            guard let index = items.firstIndex(where: { $0.itemId == step.itemId }) else { continue }
            if step.grade == .again { SecondPass.insert(after: index, in: &items) }
            next = max(next, index + 1)
        }
        return (items, next)
    }
}

/// Plays the items of one session one after the other: puzzles, mistakes, positions to review.
@MainActor @Observable
final class RunnerModel {
    let session: TrainSession
    private(set) var items: [TrainItem]
    private(set) var index: Int
    private(set) var run: PuzzleRun?
    private(set) var streak: Int
    private(set) var rating: PuzzleRating?
    /// What the item on the board did to the rating.
    private(set) var ratingChange: Int?
    private(set) var isDone = false
    /// Every item has its answer, but more are on their way.
    private(set) var waitsForMore = false
    private(set) var isGrading = false
    private(set) var isEnding = false
    /// "No more puzzles right now."
    private(set) var ranDry = false
    /// The board jumps to a new item instead of sliding.
    private(set) var jumps = true
    /// Answers in the whole session.
    private(set) var graded: Int
    /// Who shows the news as toasts. What happened before somebody listened comes at once.
    @ObservationIgnored var tell: ((RunnerNews) -> Void)? {
        didSet {
            guard let tell else { return }
            untold.forEach(tell)
            untold = []
        }
    }
    @ObservationIgnored private var untold: [RunnerNews] = []
    private func say(_ news: RunnerNews) { if let tell { tell(news) } else { untold.append(news) } }

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let sleep: (Duration) async throws -> Void
    @ObservationIgnored private var note: SessionNote
    @ObservationIgnored private var prepared: (id: String, puzzle: PreparedPuzzle?)?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var shownAt = 0.0
    @ObservationIgnored private var startedAt = 0.0
    @ObservationIgnored private var hasMore: Bool
    @ObservationIgnored private var extending: Task<Void, Never>?
    @ObservationIgnored private var themes: [String: String] = [:]
    @ObservationIgnored private var newestPuzzle: String?
    @ObservationIgnored private var solved = 0
    @ObservationIgnored private var isFlawless = true

    init(_ session: TrainSession, _ services: AppServices, sleep: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.session = session
        self.services = services
        self.sleep = sleep
        note = SessionNote.load(session.ref, services)
        let start = note.resume(session)
        (items, index) = start
        // Skipped items are behind us too, but the server never gets an answer for them.
        graded = max(0, start.index - note.steps.count { $0.grade == nil })
        streak = session.header.solveStreak
        rating = session.header.rating.map { PuzzleRating(value: $0.value, deviation: $0.rd, volatility: $0.vol) }
        hasMore = session.stream
        startedAt = services.clock.nowMs
        show()
    }

    // MARK: What is on the screen

    var item: TrainItem? { items.indices.contains(index) ? items[index] : nil }
    var isPuzzles: Bool { session.kind == .puzzles }
    var isPractice: Bool { session.kind == .practice }
    var isGraded: Bool { run?.phase == .graded }

    /// "Mistake Bank · 2 of 10"
    var title: String {
        let place = isDone ? items.count : min(index + 1, items.count)
        return "\(session.header.title) · \(place) of \(items.count)"
    }

    var status: String { isDone ? "Session done" : waitsForMore ? "Loading more puzzles…" : run?.status ?? "" }

    var streakLine: (text: String, isReset: Bool) {
        let isReset = run?.showsStreakReset == true && !isDone
        guard isPuzzles, let rating else { return isReset ? ("Streak reset", true) : ("Streak \(streak)", false) }
        let change = isGraded ? ratingChange.flatMap { $0 == 0 ? nil : $0 > 0 ? " +\($0)" : " −\(-$0)" } ?? "" : ""
        return ("Rating \(rating.shown)\(change) · \(isReset ? "streak reset" : "Streak \(streak)")", isReset)
    }

    var board: BoardModel {
        guard let run, let item else { return BoardModel(fen: FEN.initial) }
        return TrainerBoard.model(
            run.board(lastMove: item.lastMove.flatMap { ExerciseBoard.LastMove($0) }), orientation: item.orient, jumps: jumps)
    }

    var themeList: [ThemeOption]? { session.themes }

    // MARK: The item

    private func prepare(_ item: TrainItem) -> PreparedPuzzle? {
        if let prepared, prepared.id == item.itemId { return prepared.puzzle }
        guard item.kind != .openingLine, item.kind != .unknown else { return nil }
        return PreparedPuzzle(fen: item.fen, setup: item.setup, solution: item.solution, accept: item.accept)
    }

    /// Puts the item at `index` on the board, past those that cannot be played.
    private func show() {
        timer?.cancel()
        ratingChange = nil
        while let item {
            guard let puzzle = prepare(item) else {
                skipBroken(item)
                continue
            }
            run = PuzzleRun(
                puzzle,
                texts: PuzzleTexts(
                    hint: item.text.hint, stepHints: item.text.stepHints ?? [], correct: item.text.correct, gameMoveAgain: item.text.wrongGameMove,
                    verified: item.text.verified),
                gameMove: item.context?.playedUci, namesBestMove: item.kind == .reviewPosition)
            jumps = true
            waitsForMore = false
            shownAt = services.clock.nowMs
            if items.indices.contains(index + 1) { prepared = (items[index + 1].itemId, prepare(items[index + 1])) }
            services.analytics.capture(
                "train_item_shown",
                [
                    "kind": .string(item.kind.rawValue), "theme": .string(item.theme.key), "rating": item.rating.map { .int(Int64($0)) } ?? .null,
                    "pass": .int(Int64(item.pass)), "index": .int(Int64(index)),
                ])
            goOn()
            fetchMore()
            return
        }
        fetchMore()
        if extending != nil { waitsForMore = true } else { finish() }
    }

    private func skipBroken(_ item: TrainItem) {
        index += 1
        guard item.kind != .openingLine, item.kind != .unknown else { return }
        say(.skippedBroken)
        let report: Report? =
            if let ref = item.cardRef { .mistake(ref: ref, fen: item.fen, .illegalMove) } else if let id = item.puzzleId { .puzzle(id: id, fen: item.fen, .illegalMove) } else { nil }
        if let report { Task { [services] in _ = try? await services.api.value(.report(report)) } }
    }

    /// Plays what plays by itself: the opponent's moves and the solution.
    private func goOn() {
        timer?.cancel()
        guard let wait = run?.wait else { return }
        timer = Task { [weak self, sleep] in
            guard (try? await sleep(wait)) != nil, !Task.isCancelled else { return }
            self?.advance()
        }
    }

    private func advance() {
        guard var next = run else { return }
        let wasSetup = next.phase == .setup
        next.advance()
        update(next)
        if let move = wasSetup ? next.puzzle.setup : next.puzzle.line[safe: next.ply - 1] { services.sounds.play(SoundCue(move), gain: 0.7) }
        goOn()
    }

    private func update(_ next: PuzzleRun) {
        let wasGraded = isGraded
        let hadFailed = run?.record.failed == true
        jumps = false
        run = next
        guard let item, item.pass == 1 else { return }
        // The streak ends at the wrong move, not at the grade.
        if !hadFailed, next.record.failed { streak = 0 }
        guard next.phase == .graded, !wasGraded else { return }
        streak = next.record.streak(after: streak)
        if item.kind == .puzzle, !isPractice, let rating, let strength = item.rating {
            let result = rating.after(puzzle: strength, score: next.record.score)
            self.rating = result.rating
            ratingChange = result.change
        }
    }

    // MARK: The person

    func play(_ move: BoardMove) {
        guard var next = run, next.isMembersTurn else { return }
        let ply = next.ply
        guard next.play(move.uci) else { return }
        update(next)
        switch next.phase {
        case .wrong:
            services.sounds.play(.illegal)
            services.haptics.play(.answerWrong)
        default:
            if let played = next.accepted ?? next.puzzle.line[safe: ply] { services.sounds.play(SoundCue(played)) }
            services.haptics.play(next.phase == .graded ? .answerCorrect : .moveLanded)
        }
        goOn()
    }

    func hint() {
        guard var next = run else { return }
        next.showHint()
        guard next.hint != run?.hint else { return }
        services.haptics.play(.select)
        update(next)
    }

    func tryAgain() {
        guard var next = run else { return }
        next.tryAgain()
        update(next)
    }

    func showSolution() {
        guard var next = run else { return }
        next.showSolution()
        update(next)
        goOn()
    }

    /// The answer is on the disk before the next item comes (§8.5). It is sent in the background.
    func grade(_ grade: TrainGrade) async {
        guard !isGrading, let item, let run, run.phase == .graded else { return }
        isGrading = true
        defer { isGrading = false }
        let record = run.record
        let suggested = TrainGrade(rawValue: record.suggested.rawValue) ?? .good
        let time = services.clock.nowMs - shownAt
        let attempt = TrainAttempt(
            sessionRef: session.ref, item: item, solved: !record.shown, firstTry: record.firstTry, hintsUsed: record.hints, wrongMoves: run.wrongMoves,
            solutionShown: record.shown, timeMs: Int(time), grade: grade, suggestedGrade: suggested, reviewedAt: services.clock.now)
        do {
            try await services.outbox.enqueue(OutboxEntry(attempt))
        } catch {
            return say(.notSaved)
        }
        services.haptics.play(.select)
        themes[attempt.clientAttemptId] = item.theme.label
        if item.kind == .puzzle { newestPuzzle = attempt.clientAttemptId }
        note.steps.append(.init(itemId: item.itemId, grade: grade))
        note.save(services)
        graded += 1
        if !record.shown { solved += 1 }
        if !record.firstTry { isFlawless = false }
        if let back = item.preview?[grade] { say(.comesBack(Self.interval(back.label))) }
        if grade == .again { SecondPass.insert(after: index, in: &items) }
        countDown(item)
        services.analytics.capture(
            "train_item_graded",
            [
                "grade": .string(grade.rawValue), "suggested": .string(suggested.rawValue), "overridden": .bool(grade != suggested),
                "first_try": .bool(record.firstTry), "hints": .int(Int64(record.hints)), "wrongs": .int(Int64(record.wrongs)),
                "time_ms": .int(Int64(max(0, time))), "kind": .string(item.kind.rawValue), "pass": .int(Int64(item.pass)),
                "interval_days": item.preview?[grade].map { .double($0.days) } ?? .null, "offline": .bool(services.realtime.status == .offline),
            ])
        Task { [services] in
            await services.outbox.flush()
            await services.api.markStale(Self.stale)
        }
        next()
    }

    /// One due card less, before the server says so.
    private func countDown(_ item: TrainItem) {
        guard item.pass == 1, item.preview != nil, session.countsTowardCap, item.cardRef?.hasPrefix("m_") == true else { return }
        services.session.update { if let due = $0.badges?.bankDue { $0.badges?.bankDue = max(0, due - 1) } }
    }

    static let stale = ["/api/train/today", "/api/train/bank", "/api/home"]

    /// "4 days" → "Back in 4 days"; "< 10 min" → "Back in under 10 min".
    static func interval(_ label: String) -> String { "Back in \(label.replacingOccurrences(of: "< ", with: "under "))" }

    private func next() {
        index += 1
        show()
    }

    /// Not today. A card stays hidden until tomorrow.
    func skip() {
        guard let item else { return }
        note.steps.append(.init(itemId: item.itemId, grade: nil))
        note.save(services)
        if let card = item.cardRef {
            Task { [services, session, weak self] in
                do { _ = try await services.api.value(.skipCard(card, session: session.ref)) } catch { self?.say(.notSkipped) }
            }
        }
        next()
    }

    // MARK: More puzzles

    /// Two items before the end, after the last one of the first pass (§7.8).
    private func fetchMore() {
        guard hasMore, extending == nil, items.count - 1 - index <= 2, let last = items.last(where: { $0.pass == 1 }) else { return }
        ranDry = false
        extending = Task { [weak self, services, session] in
            do throws(APIError) {
                let more = try await services.api.value(.extendSession(session.ref, after: last.itemId))
                self?.append(more)
            } catch {
                self?.moreFailed(error)
            }
        }
    }

    private func append(_ more: SessionExtension) {
        extending = nil
        let known = Set(items.map(\.itemId))
        let new = more.items.filter { !known.contains($0.itemId) }
        items += new
        hasMore = more.stream && !new.isEmpty && items.count < SecondPass.maximumItems
        if waitsForMore { show() }
    }

    private func moreFailed(_ error: APIError) {
        extending = nil
        if error.code == .conflict { hasMore = false } else { ranDry = true }
        if waitsForMore { finish() }
    }

    // MARK: The end

    private func finish() {
        waitsForMore = false
        guard !isDone else { return }
        isDone = true
        run = nil
        Task { [services] in await services.outbox.flush() }
    }

    var doneText: String {
        session.stream
            ? "Session done · \(graded) graded. Next reviews are scheduled."
            : "Session done · \(graded) of \(items.count) graded. Next reviews are scheduled."
    }

    var hasUnsent: Bool { services.outbox.pendingCount > 0 }

    enum Exit: Equatable { case summary(graded: Int), leave, offline }

    /// Sends what is left, for 3 seconds at most, and closes the session (§6.7).
    func end(_ reason: SessionEndReason) async -> Exit {
        guard !isEnding else { return .offline }
        timer?.cancel()
        isEnding = true
        defer { isEnding = false }
        let outbox = services.outbox
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await outbox.flush() }
            group.addTask { try? await Task.sleep(for: .seconds(3)) }
            await group.next()
            group.cancelAll()
        }
        var isConnected = true
        do throws(APIError) {
            let summary = try await services.api.value(.endSession(session.ref, reason))
            await services.api.keep(summary, as: .sessionSummary(session.ref))
        } catch {
            isConnected = !error.isConnectivity
        }
        await services.api.markStale(Self.stale + ["/api/me/badges"])
        services.analytics.capture(
            reason == .done ? "train_session_completed" : "train_session_abandoned",
            [
                "kind": .string(session.kind.rawValue), "solved": .int(Int64(solved)), "total": .int(Int64(items.count)),
                "perfect": .bool(isDone && isFlawless), "duration_s": .int(Int64((services.clock.nowMs - startedAt) / 1000)),
            ])
        if graded == 0 { return .leave }
        return isConnected ? .summary(graded: graded) : .offline
    }

    func leave() {
        timer?.cancel()
        Task { [services] in await services.outbox.flush() }
    }

    // MARK: Answers of the server

    /// Runs as long as the screen lives.
    func listen() async {
        for await receipt in services.outbox.receipts() {
            if let results = receipt.results { received(results) }
        }
    }

    func received(_ answer: AttemptResults) {
        for result in answer.results {
            guard let theme = themes.removeValue(forKey: result.clientAttemptId.lowercased()) else { continue }
            if let milestone = result.theme?.milestone { say(.milestone("Milestone · \(theme.lowercased()) \(milestone)%")) }
            if result.status == .rejected, result.reason == .badItem {
                services.analytics.report(APIError(code: .validationFailed), context: "train attempt: bad item")
            }
            // Only the newest puzzle knows the whole rating.
            if result.clientAttemptId.lowercased() == newestPuzzle, let state = answer.rating, !isGraded {
                rating = PuzzleRating(value: state.value, deviation: state.rd, volatility: state.vol)
            }
        }
    }
}

/// What the runner wants to say in passing.
enum RunnerNews: Equatable {
    case comesBack(String), milestone(String), skippedBroken, notSkipped, notSaved
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}

extension ExerciseBoard.LastMove {
    init?(_ squares: MoveSquares) {
        guard let from = Square(squares.from), let to = Square(squares.to) else { return nil }
        self.init(from: from, to: to)
    }
}

extension SoundCue {
    init(_ move: LineMove) {
        self =
            if move.san.hasSuffix("+") || move.san.hasSuffix("#") { .check } else if move.san.contains("=") { .promote } else if move.san.hasPrefix("O") {
                .castle
            } else if move.san.contains("x") { .capture } else { .move }
    }
}

/// The trainer's marks in the board's words (07 §7.5).
enum TrainerBoard {
    static let hint = RCColorValue(0x0369A1, 0.9)

    static func model(_ board: ExerciseBoard, orientation: Side, jumps: Bool) -> BoardModel {
        var model = BoardModel(
            fen: board.fen, orientation: orientation, lastMove: board.lastMove.map { BoardMove(from: $0.from, to: $0.to) }, check: board.check,
            transition: jumps ? .none : .normal)
        for (square, mark) in board.marks {
            model.highlights[square] =
                switch mark {
                case .wrongFrom, .wrongTo: .red
                case .solved: .green
                case .shown: .blue
                }
        }
        if let ring = board.ring { model.rings = [ring: hint] }
        if let arrow = board.arrow { model.arrows = [BoardArrow(arrow, paint: .color(RCColorValue(0x0369A1)))] }
        if let badge = board.badge { model.badges = [badge.square: .grade(badge.kind == .best ? .best : .good)] }
        if let mover = board.mover, let chess = try? Chess(fen: board.fen) {
            model.input = .move(mover, chess.boardTargets)
        } else {
            model.input = .locked()
        }
        return model
    }
}
