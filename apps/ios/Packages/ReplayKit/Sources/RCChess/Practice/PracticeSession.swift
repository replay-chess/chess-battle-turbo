import Observation

/// A hint in practice: first the piece, then an arrow for the move.
public struct PracticeHint: Hashable, Sendable {
    /// 1 or 2
    public var level: Int
    public var text: String
    /// The move to draw; only at level 2.
    public var arrow: UCIMove?
    /// The engine's move, for the coach's request.
    var best: String

    /// Nil when `best` does not move a piece of the side to move.
    init?(level: Int, position: Chess, best: String) {
        guard let move = UCIMove(best), let piece = position[move.from], piece.side == position.turn else { return nil }
        self.level = level
        self.best = best
        text = "Hint: look at your \(piece.kind.name) on \(move.from)."
        if level == 2 {
            text += " The arrow shows where it goes."
            arrow = move
        }
    }
}

/// Practice on the screen: the member's moves, the engine's replies, take back, looking back, and hints.
@MainActor
@Observable
public final class PracticeSession {
    /// Where the position comes from. It is part of the engine's dice.
    public enum Source: String, Hashable, Sendable { case game, position, fen }

    /// The coach's words for a hint from `POST /api/coach/hint`, or nil when they cannot be had.
    public typealias CoachWords = @Sendable (_ fen: String, _ level: Int, _ best: String) async -> String?

    public private(set) var game: PracticeGame
    public private(set) var isEngineReady = false
    /// "Engine didn’t start." Call `retry()`.
    public private(set) var engineFailed = false
    public private(set) var isThinking = false
    public private(set) var hint: PracticeHint?
    /// Number of moves in the position the member looks at; nil: the live one.
    public private(set) var viewed: Int?
    public let elo: Int
    /// After every move, for the sound.
    @ObservationIgnored public var onMove: (@MainActor (Move) -> Void)?

    @ObservationIgnored private let source: Source
    @ObservationIgnored private let engine: any EngineProtocol
    @ObservationIgnored private let bot: BotEngine
    @ObservationIgnored private var engineLease: EngineLease?
    @ObservationIgnored private let time: BotGameTime
    @ObservationIgnored private let random: @Sendable () -> Double
    @ObservationIgnored private let coachWords: CoachWords?
    @ObservationIgnored private var isStarted = false
    @ObservationIgnored private var servedWords: [String: String] = [:]
    @ObservationIgnored private var startTask: Task<Void, Never>?
    @ObservationIgnored private var replyTask: Task<Void, Never>?
    @ObservationIgnored private var hintTask: Task<Void, Never>?

    /// - Parameter coachWords: nil without the coach: hints keep their plain words.
    public init(
        _ game: PracticeGame, source: Source, elo: Int, engine: any EngineProtocol, time: BotGameTime = .device,
        random: @escaping @Sendable () -> Double = { .random(in: 0..<1) }, coachWords: CoachWords? = nil
    ) {
        self.game = game
        self.source = source
        self.elo = elo
        self.engine = engine
        bot = BotEngine(engine)
        self.time = time
        self.random = random
        self.coachWords = coachWords
    }

    // MARK: Screen

    /// The screen appears, or the app returns to the foreground.
    public func start() {
        guard !isStarted else { return }
        isStarted = true
        engineLease = engine.lease()
        startTask = Task { [bot] in
            await bot.newGame()
            guard !Task.isCancelled else { return }
            isEngineReady = true
            letEngineMove()
        }
    }

    /// The screen goes, or the app leaves the foreground.
    public func stop() {
        isStarted = false
        engineLease = nil
        startTask?.cancel()
        hintTask?.cancel()
        cancelReply()
    }

    public func retry() {
        engineFailed = false
        letEngineMove()
    }

    // MARK: The member

    /// The board takes the member's moves.
    public var acceptsMoves: Bool {
        isEngineReady && !engineFailed && !isThinking && viewed == nil && game.end == nil
            && game.chess.turn == game.human
    }

    public func play(_ move: UCIMove) {
        guard acceptsMoves, let played = game.play(move) else { return }
        moved(played)
    }

    public func takeBack() {
        guard game.canTakeBack else { return }
        cancelReply()
        game.takeBack()
        changed()
    }

    public var canReset: Bool { !game.moves.isEmpty || viewed != nil }
    public func reset() {
        guard canReset, let start = PracticeGame(startFEN: game.startFEN, human: game.human) else { return }
        cancelReply()
        game = start
        changed()
    }

    /// Looks at the position after `count` moves. The engine waits until the member is back at the live position.
    public func view(after count: Int) {
        viewed = count >= game.moves.count ? nil : max(0, count)
        if viewed == nil { letEngineMove() } else { cancelReply() }
    }

    /// The position on the board.
    public var position: PracticeGame.Position { game.position(after: viewed ?? game.moves.count) }

    private func moved(_ move: Move) {
        changed()
        onMove?(move)
    }

    private func changed() {
        viewed = nil
        hintTask?.cancel()
        hint = nil
        letEngineMove()
    }

    // MARK: The engine

    private func letEngineMove() {
        guard isStarted, isEngineReady, !engineFailed, viewed == nil, game.isEnginesTurn, replyTask == nil else {
            return
        }
        isThinking = true
        let (startFEN, moves) = (game.startFEN, game.moves.map(\.uci))
        let earliest = time.now() + BotManners.thinkDelay(random: random(), legalMoves: 20, remaining: nil)
        replyTask = Task { [bot, time, elo, ref = "practice:\(source.rawValue)"] in
            do {
                let reply = try await bot.reply(ref: ref, startFEN: startFEN, moves: moves, elo: elo)
                try await time.sleep(max(0, earliest - time.now()))
                try Task.checkCancellation()
                replyTask = nil
                isThinking = false
                if let move = reply.flatMap({ UCIMove($0) }), let played = game.play(move) {
                    moved(played)
                } else {
                    engineFailed = true
                }
            } catch {
                guard !Task.isCancelled else { return }
                replyTask = nil
                isThinking = false
                engineFailed = true
            }
        }
    }

    private func cancelReply() {
        replyTask?.cancel()
        replyTask = nil
        isThinking = false
    }

    // MARK: Hints

    /// Both hints of this position were shown.
    public var canHint: Bool { acceptsMoves && hint?.level != 2 }

    public func showHint() {
        guard canHint else { return }
        let position = game.chess
        if let best = hint?.best {
            show(PracticeHint(level: 2, position: position, best: best), position)
            return
        }
        let moves = game.moves.map(\.uci)
        hintTask?.cancel()
        hintTask = Task { [bot, startFEN = game.startFEN] in
            guard let best = try? await bot.bestMove(startFEN: startFEN, moves: moves), !Task.isCancelled else {
                return
            }
            show(PracticeHint(level: 1, position: position, best: best), position)
        }
    }

    /// Shows the plain words, or the coach's own template at once and then the server's words.
    private func show(_ hint: PracticeHint?, _ position: Chess) {
        self.hint = hint
        guard let coachWords, let hint else { return }
        let fen = position.fen
        let key = "\(FEN.positionKey(fen))|\(hint.best)|\(hint.level)"
        if let words = servedWords[key] ?? HintText.text(level: hint.level, position: position, best: hint.best) {
            self.hint?.text = words
        }
        guard servedWords[key] == nil else { return }
        let shown = self.hint
        Task {
            guard let words = await coachWords(fen, hint.level, hint.best) else { return }
            servedWords[key] = words
            if self.hint == shown, game.chess.fen == fen { self.hint?.text = words }
        }
    }

    // MARK: Words

    /// "Engine 1400 plays Black. Untimed and unrated; take back as often as you like."
    public var intro: String {
        let isFirst = game.moves.isEmpty && game.chess.turn != game.human
        return "Engine \(elo) plays \(game.human.opposite.name). "
            + (isFirst ? "The engine moves first." : "Untimed and unrated; take back as often as you like.")
    }

    /// The line under the board. Nil when the game is over: show `game.endText`.
    public var status: String? {
        if engineFailed { return "Engine didn’t start." }
        if !isEngineReady { return "Starting the engine" }
        if game.end != nil { return nil }
        if viewed != nil { return "Viewing an earlier move. Play from the live position." }
        return game.chess.turn == game.human ? "Engine ready · your move as \(game.human.name)" : "Engine thinking…"
    }

    /// Next to the engine's name: "Thinking"
    public var engineStatus: String {
        engineFailed ? "Not started" : !isEngineReady ? "Loading" : isThinking ? "Thinking" : "Ready"
    }

    /// Next to the member's name: "Your move"
    public var memberStatus: String {
        if viewed != nil { return "Viewing" }
        if game.end != nil { return "Game over" }
        if !isEngineReady { return "Waiting for the engine" }
        return game.chess.turn == game.human ? "Your move" : "Engine to move"
    }

    /// "Practice board. Position after 12.Ba4. White to move. Your move."
    public var boardLabel: String {
        let position = position
        let place = position.label.map { "Position after \($0)." } ?? "Start position."
        return "Practice board. \(place) \(position.turn.name) to move.\(acceptsMoves ? " Your move." : "")"
    }
}
