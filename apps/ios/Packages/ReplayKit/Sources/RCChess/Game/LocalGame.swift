/// A game on this device against the bot: rules, clocks, ends, undo, and what is saved and sent.
///
/// It keeps no timers. The owner passes the time in and calls `tick(at:)` when `flagTime` is over. Both clocks stand
/// still for the first two moves; a clock at zero loses.
public struct LocalGame: Sendable {
    public enum Phase: Hashable, Sendable {
        /// Moves are locked until this time, or until the member is ready.
        case study(until: Milliseconds)
        case playing
        case ended(LocalGameEnd)
    }

    public enum Refusal: Error, Hashable, Sendable {
        case notYourTurn, illegal, promotionNeeded, ended, study
    }

    public enum Played: Hashable, Sendable {
        case move(Move)
        /// The mover's time was over: the game is lost and the move was not played.
        case tooLate
    }

    public let ref: String
    public let startFEN: String
    /// Half-moves before the start position.
    public let startPly: Int
    public let human: Side
    public let clock: ClockSetting?

    public private(set) var chess: Chess
    public private(set) var moves: [Move]
    /// What the mover had left after each move; empty without a clock.
    public private(set) var clocksAfterMoves: [Milliseconds]
    /// Values at `clocks.at`. While `isPaused` the running clock stands still.
    public private(set) var clocks: Clocks
    public private(set) var phase: Phase
    /// Goes up with every move, undo and new hint level, not with the end.
    public private(set) var rev: Int
    public private(set) var assists: BotAssists
    public private(set) var startedAt: Milliseconds
    /// The ply of the member's open draw offer.
    public private(set) var drawOfferPly: Int?
    /// The next draw offer is possible from this ply on.
    public private(set) var nextDrawOfferPly = 0

    /// Both clocks before each move, for undo.
    private var clocksBefore: [Clocks]
    private var pausedAt: Milliseconds?
    var hintProgress: BotHint.Progress?

    // MARK: Start and resume

    /// Nil when the moves are not legal.
    public init?(_ snapshot: BotGameSnapshot, at now: Milliseconds) {
        self.init(
            snapshot, rev: snapshot.rev, moves: snapshot.moves, clocksAfterMoves: snapshot.clocksAfterMoves,
            startedAt: now,
            at: now)
        if clock != nil, let remaining = snapshot.remaining {
            clocks.white = remaining.white
            clocks.black = remaining.black
        }
        if let end = snapshot.end {
            clocks.run = nil
            phase = .ended(end)
        } else if let study = snapshot.study, moves.isEmpty {
            phase = .study(until: now + max(0, study))
        }
    }

    /// The game as the journal has it. The time spent on the current move stays spent; the time away is not charged.
    public init?(_ snapshot: BotGameSnapshot, journal: BotGameJournal, at now: Milliseconds) {
        self.init(
            snapshot, rev: journal.rev, moves: journal.moves, clocksAfterMoves: journal.clocksMs,
            startedAt: journal.startedAt, at: now)
        assists = journal.assists
        if let running = journal.running, running.side == clocks.run, running.ply == moves.count {
            clocks[running.side] = min(clocks[running.side], running.ms)
        }
        if let completion = journal.pendingComplete {
            if let final = completion.finalClocksMs { clocks = Clocks(white: final.w, black: final.b, at: now) }
            clocks.run = nil
            phase = .ended(
                LocalGameEnd(
                    winner: completion.result.winner, method: completion.method, ply: ply, at: completion.endedAtClient,
                    abortedBy: completion.method == .aborted ? human : nil))
        } else if let study = snapshot.study, moves.isEmpty {
            phase = .study(until: now + max(0, study))
        }
    }

    private init?(
        _ snapshot: BotGameSnapshot, rev: Int, moves uci: [String], clocksAfterMoves: [Milliseconds],
        startedAt: Milliseconds, at now: Milliseconds
    ) {
        guard let replay = try? ChessRules.replay(startFEN: snapshot.startFEN, moves: uci) else { return nil }
        ref = snapshot.ref
        startFEN = snapshot.startFEN
        startPly = FEN.startPly(snapshot.startFEN)
        human = snapshot.human
        clock = snapshot.clock
        chess = replay.chess
        moves = replay.moves
        self.clocksAfterMoves = clock == nil ? [] : clocksAfterMoves
        phase = .playing
        self.rev = rev
        assists = BotAssists()
        self.startedAt = startedAt

        // A side's clock before a move is what it had after its own last move, or the start time.
        var current = Clocks.initial((clock?.initialSeconds ?? 0) * 1000, at: now)
        clocksBefore = []
        for (index, move) in replay.moves.enumerated() {
            clocksBefore.append(current)
            if self.clocksAfterMoves.indices.contains(index) { current[move.side] = self.clocksAfterMoves[index] }
        }
        if clock != nil, moves.count >= 2 { current.run = chess.turn }
        clocks = current
    }

    // MARK: State

    public var bot: Side { human.opposite }
    public var isBotsTurn: Bool { !hasEnded && chess.turn == bot }
    public var end: LocalGameEnd? {
        if case .ended(let end) = phase { end } else { nil }
    }
    public var hasEnded: Bool { end != nil }
    public var isStudying: Bool {
        if case .study = phase { true } else { false }
    }
    public var isPaused: Bool { pausedAt != nil }
    /// Half-moves since the first move of the game the start position comes from.
    public var ply: Int { startPly + moves.count }
    public var uciMoves: [String] { moves.map(\.uci) }
    public var canAbort: Bool { !hasEnded && moves.count < 2 }
    public var canOfferDraw: Bool {
        phase == .playing && drawOfferPly == nil && BotManners.canOfferDraw(plies: moves.count)
    }

    /// When the running clock is at zero, or the study time is over. Nil while neither counts down.
    public var nextDeadline: Milliseconds? {
        switch phase {
        case .study(let until): until
        case .playing: isPaused ? nil : clocks.flagTime
        case .ended: nil
        }
    }

    // MARK: Playing

    /// Plays a move for `side`. On a refusal nothing changes.
    public mutating func play(_ uci: String, by side: Side, at now: Milliseconds) -> Result<Played, Refusal> {
        switch phase {
        case .ended: return .failure(.ended)
        case .study: return .failure(.study)
        case .playing: break
        }
        guard chess.turn == side else { return .failure(.notYourTurn) }
        guard let squares = UCIMove(uci) else { return .failure(.illegal) }
        if squares.promotion == nil, ChessRules.isPromotion(chess.fen, from: squares.from, to: squares.to) {
            return .failure(.promotionNeeded)
        }
        var next = chess
        guard let move = next.play(squares) else { return .failure(.illegal) }

        resume(at: now)
        let before = clocks
        if let clock {
            if moves.count >= 2 {
                guard
                    case .charged(let charge) = clocks.charging(side, at: now, increment: clock.incrementSeconds * 1000)
                else {
                    clocks[side] = 0
                    finish(ChessRules.timeoutEnd(chess.fen, flagged: side), at: now)
                    return .success(.tooLate)
                }
                clocks = charge.clocks
            }
            clocksAfterMoves.append(clocks[side])
            if moves.count == 1 { clocks = clocks.running(next.turn, from: now) }
        }
        chess = next
        moves.append(move)
        clocksBefore.append(before)
        rev += 1
        declineDrawOffer()
        if let boardEnd = ChessRules.boardEnd(chess) { finish(boardEnd, at: now) }
        return .success(.move(move))
    }

    /// Ends the study time or a game whose running clock is at zero. False when neither is due.
    @discardableResult
    public mutating func tick(at now: Milliseconds) -> Bool {
        switch phase {
        case .study(let until):
            guard now >= until else { return false }
            phase = .playing
        case .playing:
            guard !isPaused, let side = clocks.run, clocks.rawRemaining(side, at: now) <= 0 else { return false }
            clocks[side] = 0
            finish(ChessRules.timeoutEnd(chess.fen, flagged: side), at: now)
        case .ended:
            return false
        }
        return true
    }

    /// "I'm Ready"
    public mutating func endStudy() {
        if isStudying { phase = .playing }
    }

    public mutating func resign(at now: Milliseconds) {
        finish(ChessRules.BoardEnd(.resignation, winner: bot), at: now)
    }

    /// Only before the second move.
    @discardableResult
    public mutating func abort(at now: Milliseconds) -> Bool {
        guard canAbort else { return false }
        finish(ChessRules.BoardEnd(.aborted), at: now, abortedBy: human)
        return true
    }

    private mutating func finish(_ end: ChessRules.BoardEnd, at now: Milliseconds, abortedBy: Side? = nil) {
        guard !hasEnded else { return }
        resume(at: now)
        clocks = clocks.stopped(at: now)
        drawOfferPly = nil
        phase = .ended(LocalGameEnd(winner: end.winner, method: end.method, ply: ply, at: now, abortedBy: abortedBy))
    }

    // MARK: Draws, undo, hints

    /// Offers the bot a draw. False when that is not possible now; `nextDrawOfferPly` may lie ahead.
    public mutating func offerDraw() -> Bool {
        guard canOfferDraw, ply >= nextDrawOfferPly else { return false }
        drawOfferPly = ply
        return true
    }

    public mutating func answerDraw(accepted: Bool, at now: Milliseconds) {
        guard drawOfferPly != nil else { return }
        if accepted { finish(ChessRules.BoardEnd(.agreement), at: now) } else { declineDrawOffer() }
    }

    /// The bot said no, or a move was played while the offer stood.
    private mutating func declineDrawOffer() {
        guard let offer = drawOfferPly else { return }
        drawOfferPly = nil
        nextDrawOfferPly = offer + BotManners.drawCooldown
    }

    /// Takes the member's last move back, and the bot's reply when there is one. The clocks go back too. Returns the
    /// moves taken back, or nil when there are none.
    public mutating func undo(at now: Milliseconds) -> [Move]? {
        guard !hasEnded else { return nil }
        let keep = moves.count - (chess.turn == human ? 2 : 1)
        guard keep >= 0, moves[keep].side == human else { return nil }
        let removed = Array(moves[keep...])
        for _ in removed { _ = chess.undo() }
        moves.removeLast(removed.count)
        if clock != nil {
            clocks = clocksBefore[keep].running(keep >= 2 ? human : nil, from: now)
            clocksAfterMoves = Array(clocksAfterMoves.prefix(keep))
        }
        clocksBefore.removeLast(removed.count)
        pausedAt = nil
        drawOfferPly = nil
        rev += 1
        assists.undos += 1
        return removed
    }

    /// "Took back 11.Bxb5+ and 11…Nbd7." for what `undo(at:)` returned.
    public func tookBack(_ removed: [Move]) -> String {
        GameText.tookBack(removed.map(\.san), firstPly: moves.count + 1, startPly: startPly)
    }

    /// A new hint level was shown.
    mutating func countHint(_ level: Int) {
        hintProgress = .advanced(hintProgress, fen: chess.fen, to: level)
        assists.hints += 1
        rev += 1
    }

    // MARK: Pause

    /// The app is out of sight: the running clock stands still.
    public mutating func pause(at now: Milliseconds) {
        guard !hasEnded, pausedAt == nil, clocks.run != nil else { return }
        pausedAt = now
    }

    public mutating func resume(at now: Milliseconds) {
        clocks = shown(at: now)
        pausedAt = nil
    }

    /// The clocks wait: the app is out of sight.
    public var isPaused: Bool { pausedAt != nil }

    /// Clocks to show: the running side counts down from `at`, without the time of a pause.
    public func shown(at now: Milliseconds) -> Clocks {
        guard let pausedAt else { return clocks }
        var clocks = clocks
        clocks.at += now - pausedAt
        return clocks
    }

    // MARK: Saving

    public func journal(at now: Milliseconds) -> BotGameJournal {
        let clocks = shown(at: now)
        return BotGameJournal(
            rev: rev, moves: uciMoves, clocksMs: clocksAfterMoves, startedAt: startedAt, assists: assists,
            updatedAt: now,
            running: hasEnded
                ? nil : clocks.run.map { .init(side: $0, ply: moves.count, ms: clocks.remaining($0, at: now)) },
            pendingComplete: completion)
    }

    public var checkpoint: BotGameCheckpoint {
        BotGameCheckpoint(rev: max(1, rev), moves: uciMoves, clocksMs: clocksAfterMoves, assists: assists)
    }

    /// What the server gets when the game is over; nil before.
    public var completion: BotGameCompletion? {
        guard let end else { return nil }
        let result: BotGameCompletion.Result =
            switch end.winner {
            case .white: .white
            case .black: .black
            case nil: end.method == .aborted ? .aborted : .draw
            }
        return BotGameCompletion(
            rev: rev, moves: uciMoves, clocksMs: clocksAfterMoves, result: result, method: end.method, assists: assists,
            endedAtClient: end.at,
            finalClocksMs: clock == nil ? nil : .init(w: max(0, clocks.white), b: max(0, clocks.black)))
    }
}
