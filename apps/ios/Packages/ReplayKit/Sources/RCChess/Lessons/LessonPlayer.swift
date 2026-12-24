/// One run through a lesson: it plays the game move by move and stops where the member has to find the legend's move.
///
/// It keeps no timer: ask a `LessonPace` when the next move is due and call `tick(at:)` then.
public struct LessonPlayer: Hashable, Sendable {
    public enum Phase: Hashable, Sendable {
        case watching
        /// The next move is the member's to find.
        case guessing
        /// The same after a legal move that is not the right one.
        case wrong(Move)
        /// The move was found or shown, and is on the board.
        case answered(Answer)
        case done
    }

    public enum Answer: Hashable, Sendable { case found, foundAnother, shown }

    public enum Speed: CaseIterable, Hashable, Sendable {
        case normal, faster, double

        /// "1.5×"
        public var label: String {
            switch self {
            case .normal: "1×"
            case .faster: "1.5×"
            case .double: "2×"
            }
        }

        /// Half the number of times the normal pace.
        fileprivate var halves: Int {
            switch self {
            case .normal: 2
            case .faster: 3
            case .double: 4
            }
        }

        public var next: Speed {
            switch self {
            case .normal: .faster
            case .faster: .double
            case .double: .normal
            }
        }
    }

    /// What the server keeps. `sequence` counts from 1 inside a run.
    public struct Event: Hashable, Sendable {
        public enum Kind: Hashable, Sendable {
            case start(resume: Bool, contentVersion: Int)
            case checkpoint(ply: Int, LessonResult)
            case position(ply: Int)
            case complete(hints: Int, shown: Int, firstTry: Int, duration: Milliseconds)
        }
        public var sequence: Int
        public var kind: Kind
    }

    /// The server's record of the member's last run.
    public struct Progress: Hashable, Sendable {
        public var isCompleted: Bool
        public var lastPly: Int?
        public var contentVersion: Int
        public var results: LessonResults
        /// Moves whose hint was used but which were not found yet, kept on this device: `hinted` of that run.
        public var hinted: Set<Int>

        public init(
            isCompleted: Bool, lastPly: Int?, contentVersion: Int, results: LessonResults = [:], hinted: Set<Int> = []
        ) {
            self.isCompleted = isCompleted
            self.lastPly = lastPly
            self.contentVersion = contentVersion
            self.results = results
            self.hinted = hinted
        }

        /// A run that was not finished goes on. So does a replay of a finished lesson: only a later run sets `lastPly`
        /// again. A lesson whose text changed starts over.
        public func isResumable(_ script: LessonScript) -> Bool {
            contentVersion == script.contentVersion && (!isCompleted || lastPly != nil)
        }
    }

    public let script: LessonScript
    public private(set) var runId: String
    /// Moves of the game played so far: the board shows the position after this ply.
    public private(set) var ply: Int
    public private(set) var phase: Phase
    public private(set) var isPlaying = false
    public var speed: Speed
    /// The first result of each move the member had to find.
    public private(set) var results: LessonResults = [:]
    /// Moves whose hint was used and which are still open. Keep them on the device for `Progress.hinted`.
    public private(set) var hinted: Set<Int> = []
    /// Everything the server has to hear of this run. Send nothing before the member's first action.
    public private(set) var events: [Event] = []
    public private(set) var startedAt: Milliseconds

    private var hasWrongTry = false
    private var hasCompleted = false

    static let mostEvents = 2_000
    /// Kept free for results and the end.
    static let reservedEvents = 50
    static let longestRun = 4 * 3_600_000

    // MARK: Start

    /// A new run, or the unfinished one. That goes on at the first move that is still to be found.
    public init(
        _ script: LessonScript, runId: String, at now: Milliseconds, progress: Progress? = nil, speed: Speed = .normal
    ) {
        self.script = script
        self.runId = runId
        self.speed = speed
        startedAt = now
        ply = script.startPly
        phase = .watching
        let resumed = progress.flatMap { $0.isResumable(script) ? $0 : nil }
        if let resumed {
            if let last = resumed.lastPly, (script.startPly..<script.endPly).contains(last) {
                let next = script.checkpoints.first { $0.ply > last }
                ply = next.map { $0.ply - 1 } ?? last
            }
            results = resumed.results.filter { $0.key <= ply }
            hinted = resumed.hinted.filter { results[$0] == nil && script.step($0)?.checkpoint != nil }
        }
        if nextCheckpoint != nil { phase = .guessing }
        emit(.start(resume: resumed != nil, contentVersion: script.contentVersion))
    }

    /// "Replay for 3 Stars"
    public mutating func restart(runId: String, at now: Milliseconds) {
        self = LessonPlayer(script, runId: runId, at: now, speed: speed)
    }

    // MARK: Actions

    public var isGuessing: Bool {
        switch phase {
        case .guessing, .wrong: true
        default: false
        }
    }
    private var isWatching: Bool { !isGuessing && phase != .done }
    private var nextCheckpoint: LessonScript.Checkpoint? {
        ply < script.endPly ? script.step(ply + 1)?.checkpoint : nil
    }

    public mutating func play() {
        if isWatching { isPlaying = true }
    }

    public mutating func pause() { isPlaying = false }

    /// The next move of the running lesson.
    public mutating func tick(at now: Milliseconds) {
        if isPlaying { advance(at: now) }
    }

    public var canGoForward: Bool { isWatching }
    public mutating func next(at now: Milliseconds) {
        guard isWatching else { return }
        isPlaying = false
        advance(at: now)
    }

    public var canGoBack: Bool { ply > script.startPly }
    public mutating func previous() {
        isPlaying = false
        guard canGoBack else { return }
        ply -= 1
        phase = .watching
        hasWrongTry = false
        emit(.position(ply: ply))
    }

    /// The member's move. False when it is not possible now.
    @discardableResult
    public mutating func play(_ move: UCIMove, at now: Milliseconds) -> Bool {
        guard isGuessing, let checkpoint = nextCheckpoint, let step = script.step(ply + 1),
            var chess = try? Chess(fen: fen), chess.turn == script.legendSide, let played = chess.play(move)
        else { return false }
        if played.uci == step.uci.lowercased() {
            resolve(step, .found, at: now)
        } else if checkpoint.alsoAccept.contains(where: { $0.lowercased() == played.uci }) {
            resolve(step, .foundAnother, at: now)
        } else {
            phase = .wrong(played)
            hasWrongTry = true
        }
        return true
    }

    /// Once for each move.
    public var canHint: Bool { isGuessing && !hinted.contains(ply + 1) }
    public mutating func showHint() {
        if canHint { hinted.insert(ply + 1) }
    }

    /// "Show Me Morphy's Move"
    public mutating func showMove(at now: Milliseconds) {
        guard isGuessing, let step = script.step(ply + 1) else { return }
        resolve(step, .shown, at: now)
    }

    private mutating func advance(at now: Milliseconds) {
        if ply < script.endPly, nextCheckpoint != nil {
            phase = .guessing
            isPlaying = false
            hasWrongTry = false
            return
        }
        ply = min(ply + 1, script.endPly)
        guard ply < script.endPly else { return finish(at: now) }
        phase = .watching
        emit(.position(ply: ply))
    }

    /// The legend's move goes on the board and the lesson runs on.
    private mutating func resolve(_ step: LessonScript.Step, _ answer: Answer, at now: Milliseconds) {
        if results[step.ply] == nil {
            let result: LessonResult =
                if answer == .shown { .shown } else if hinted.contains(step.ply) { .hint } else if hasWrongTry {
                    .afterWrong
                } else { .firstTry }
            results[step.ply] = result
            emit(.checkpoint(ply: step.ply, result))
        }
        ply = step.ply
        hinted.remove(ply)
        hasWrongTry = false
        guard ply < script.endPly else { return finish(at: now) }
        phase = .answered(answer)
        isPlaying = true
        emit(.position(ply: ply))
    }

    private mutating func finish(at now: Milliseconds) {
        phase = .done
        isPlaying = false
        guard !hasCompleted else { return }
        hasCompleted = true
        emit(
            .complete(
                hints: LessonScore.count(.hint, in: results), shown: LessonScore.count(.shown, in: results),
                firstTry: LessonScore.count(.firstTry, in: results),
                duration: min(max(0, now - startedAt), Self.longestRun)))
    }

    // MARK: Events

    private mutating func emit(_ kind: Event.Kind) {
        if case .position = kind {
            guard events.count < Self.mostEvents - Self.reservedEvents, events.last?.kind != kind else { return }
        }
        guard events.count < Self.mostEvents else { return }
        events.append(Event(sequence: events.count + 1, kind: kind))
    }

    /// The next events to send after number `sent`. The server keeps only the last position, so earlier ones are left
    /// out.
    public func batch(after sent: Int, atMost count: Int = 20) -> [Event] {
        let waiting = events.dropFirst(max(0, sent)).prefix(count)
        let last = waiting.last { if case .position = $0.kind { true } else { false } }
        return waiting.filter { if case .position = $0.kind { $0 == last } else { true } }
    }
}

// MARK: - What the screen shows

extension LessonPlayer {
    public var fen: String { script.fen(at: ply) }

    /// The move that is on the board.
    private var step: LessonScript.Step? { ply > script.startPly ? script.step(ply) : nil }

    /// The marks, the hint's ring and the last move. The badge is `badge`.
    public var board: ExerciseBoard {
        let last = step.flatMap { UCIMove($0.uci) }.map { ExerciseBoard.LastMove(from: $0.from, to: $0.to) }
        var board = ExerciseBoard(fen: fen, lastMove: last)
        if let chess = try? Chess(fen: fen), chess.isCheck { board.check = chess.king(chess.turn) }
        if case .wrong(let move) = phase { board.marks = [move.from: .wrongFrom, move.to: .wrongTo] }
        if isGuessing {
            board.mover = script.legendSide
            if !canHint { board.ring = script.step(ply + 1).flatMap { UCIMove($0.uci) }?.from }
        }
        return board
    }

    /// On the square of a move that was found or shown.
    public var badge: (square: Square, badge: LessonBadge)? {
        guard let step, let checkpoint = step.checkpoint, results[step.ply] != nil, let move = UCIMove(step.uci) else {
            return nil
        }
        return (move.to, checkpoint.badge)
    }

    /// The coach's words: the story of the move, a prompt, or what became of the member's move.
    public var text: String {
        switch phase {
        case .done:
            return script.outro
        case .guessing:
            return nextCheckpoint?.prompt ?? ""
        case .wrong(let move):
            return Self.joined("Not \(script.possessive) move: \(move.san).", nextCheckpoint?.hint)
        case .answered(let answer):
            guard let step, let checkpoint = step.checkpoint else { return step?.narration ?? "" }
            switch answer {
            case .shown: return step.narration ?? checkpoint.correctText
            case .found: return Self.said(checkpoint, step)
            case .foundAnother:
                return Self.joined("Also strong. \(script.legend) played \(step.san).", Self.said(checkpoint, step))
            }
        case .watching:
            return step.map { $0.narration ?? "" } ?? script.intro
        }
    }

    private static func said(_ checkpoint: LessonScript.Checkpoint, _ step: LessonScript.Step) -> String {
        checkpoint.correctText.isEmpty ? step.narration ?? "" : checkpoint.correctText
    }

    private static func joined(_ first: String, _ second: String?) -> String {
        second.map { $0.isEmpty ? first : "\(first) \($0)" } ?? first
    }

    /// VoiceOver reads new text, but not each move of a running lesson.
    public var announcesText: Bool { !isPlaying || phase != .watching }

    public struct Challenge: Hashable, Sendable {
        public enum Part: Hashable, Sendable { case done, current, open }
        /// The one the member is working on, from 1.
        public var number: Int
        public var parts: [Part]
        /// "Challenge 1 / 3"
        public var label: String { "Challenge \(number) / \(parts.count)" }
        /// "Challenge 1 of 3"
        public var spokenLabel: String { "Challenge \(number) of \(parts.count)" }
    }

    public var challenge: Challenge {
        let plies = script.checkpoints.map(\.ply)
        let done = plies.count { $0 <= ply }
        let number =
            switch phase {
            case .done: plies.count
            case .answered: done
            default: done + 1
            }
        return Challenge(
            number: min(plies.count, max(1, number)),
            parts: plies.map { $0 <= ply ? .done : isGuessing && $0 == ply + 1 ? .current : .open })
    }

    public var stars: Int { LessonScore.stars(results) }

    /// "2 of 3 stars so far", "Lesson finished · 2 of 3 stars"
    public var starsLine: String {
        phase == .done ? "Lesson finished · \(LessonScore.label(stars))" : "\(LessonScore.label(stars)) so far"
    }

    /// "Lesson board. After 16.Qb8+"
    public var boardLabel: String {
        step.map { "Lesson board. After \(GameText.numbered($0.san, ply: $0.ply))" } ?? "Lesson board. Start position"
    }

    /// The main button. While guessing it is a caption: the member plays on the board.
    public var primaryLabel: String {
        if phase == .done { return "Finish Lesson" }
        if isGuessing { return "Play \(script.possessive) Move on the Board" }
        if isPlaying { return "Pause" }
        return canGoBack ? "Resume" : "Play Lesson"
    }

    public var showMoveLabel: String { "Show Me \(script.possessive) Move" }

    /// How much of the lesson has been played, from 0 to 1.
    public var fractionPlayed: Double {
        min(1, max(0, Double(ply - script.startPly) / Double(max(1, script.endPly - script.startPly))))
    }
}

/// When the next move of a running lesson is due: every two seconds at normal speed. A late timer shortens the next
/// wait, so the lesson does not fall behind. A timer that is a whole move late starts again instead of catching up.
///
/// Ask again after every change of the player:
///
///     while let wait = pace.wait(for: player, at: now) { sleep(wait); pace.ticked(at: now); player.tick(at: now) }
public struct LessonPace: Hashable, Sendable {
    private struct Run: Hashable, Sendable {
        var id: String
        var speed: LessonPlayer.Speed
        var anchor: Milliseconds
        var moves = 0

        /// Two seconds a move, rounded up.
        var due: Milliseconds { anchor + ((moves + 1) * 4_000 + speed.halves - 1) / speed.halves }
    }

    private var run: Run?

    public init() {}

    /// The time to wait for the next move. Nil: nothing runs.
    public mutating func wait(for player: LessonPlayer, at now: Milliseconds) -> Milliseconds? {
        guard player.isPlaying else {
            run = nil
            return nil
        }
        if run?.id != player.runId || run?.speed != player.speed {
            run = Run(id: player.runId, speed: player.speed, anchor: now)
        }
        return run.map { max(0, $0.due - now) }
    }

    public mutating func ticked(at now: Milliseconds) {
        guard var run else { return }
        if (now - run.due) * run.speed.halves > 4_000 {
            run.anchor = now
            run.moves = 0
        } else {
            run.moves += 1
        }
        self.run = run
    }
}
