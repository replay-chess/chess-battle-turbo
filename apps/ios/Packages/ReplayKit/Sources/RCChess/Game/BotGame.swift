import Observation

/// What `BotGame` needs from the app.
public struct BotGameServices: Sendable {
    public var engine: any EngineProtocol
    public var outbox: BotGameOutbox
    public var time: BotGameTime
    /// Sends the moves so far. A failure is ignored: the next checkpoint or the end covers it.
    public var checkpoint: @Sendable (_ ref: String, _ checkpoint: BotGameCheckpoint) async -> Void
    /// The server's present copy of the game, or nil when it cannot be read.
    public var fetch: @Sendable (_ ref: String) async -> BotGameSnapshot?
    /// From 0 up to 1.
    public var random: @Sendable () -> Double

    @MainActor
    public init(
        engine: any EngineProtocol, outbox: BotGameOutbox, time: BotGameTime = .device,
        random: @escaping @Sendable () -> Double = { .random(in: 0..<1) },
        checkpoint: @escaping @Sendable (_ ref: String, _ checkpoint: BotGameCheckpoint) async -> Void,
        fetch: @escaping @Sendable (_ ref: String) async -> BotGameSnapshot?
    ) {
        self.engine = engine
        self.outbox = outbox
        self.time = time
        self.random = random
        self.checkpoint = checkpoint
        self.fetch = fetch
    }
}

/// Something the screen of a bot game reacts to with a sound, a toast or a sheet.
public enum BotGameEvent: Hashable, Sendable {
    case moved(Move)
    case illegal(from: Square, to: Square)
    case promotionNeeded(from: Square, to: Square)
    /// "Took back 11.Bxb5+ and 11…Nbd7."
    case tookBack(String)
    case drawOffered
    /// The next offer is possible in this many half-moves.
    case drawDeclined(pliesToWait: Int)
    /// Too early for another offer.
    case drawTooSoon(pliesToWait: Int)
    case hintShown(level: Int)
    case ended(LocalGameEnd)
    /// The game was replaced by the server's copy.
    case reloaded
}

/// A bot game on the screen: the member's actions, the bot's replies, the clocks' ends, saving and sending.
///
/// Call `start()` when the screen appears, `stop()` when it goes, and `setHidden(_:)` when the app leaves or returns to
/// the foreground. Everything the screen shows is in the published properties.
@MainActor
@Observable
public final class BotGame {
    public private(set) var game: LocalGame
    public private(set) var isThinking = false
    public private(set) var hint: BotHint?
    /// "Engine didn't start." with Retry: call `retry()`.
    public private(set) var engineFailed = false
    /// The game goes on in another window of this app. `retry()` takes it back.
    public private(set) var isInAnotherWindow = false
    /// Hint and undo are offered. A legend's game starts without them until the member turns them on.
    public private(set) var allowsAssists: Bool
    @ObservationIgnored public var onEvent: (@MainActor (BotGameEvent) -> Void)?

    @ObservationIgnored private var snapshot: BotGameSnapshot
    @ObservationIgnored private let services: BotGameServices
    @ObservationIgnored private let bot: BotEngine
    @ObservationIgnored private var isStarted = false
    @ObservationIgnored private var isHidden = false
    @ObservationIgnored private var checkpointRev: Int
    @ObservationIgnored private var checkpointPlies: Int
    @ObservationIgnored private var isSendingEnd = false
    @ObservationIgnored private var isRefreshing = false
    @ObservationIgnored private var bestMoves: [String: String] = [:]
    @ObservationIgnored private var engineLease: EngineLease?
    @ObservationIgnored private var openingTask: Task<Void, Never>?
    @ObservationIgnored private var replyTask: Task<Void, Never>?
    @ObservationIgnored private var hintTask: Task<Void, Never>?
    @ObservationIgnored private var drawTask: Task<Void, Never>?
    @ObservationIgnored private var deadlineTask: Task<Void, Never>?

    /// The flag falls this long after zero, so the clock is really over.
    static let flagSlack = 20
    static let checkpointEvery = 10

    /// Nil when the moves of the game are not legal.
    public init?(_ snapshot: BotGameSnapshot, services: BotGameServices) {
        guard let game = Self.newest(snapshot, services: services) else { return nil }
        self.game = game
        self.snapshot = snapshot
        self.services = services
        bot = BotEngine(services.engine)
        checkpointRev = snapshot.rev
        checkpointPlies = snapshot.moves.count
        allowsAssists = !snapshot.isLegend || game.assists != BotAssists()
    }

    /// The journal when it is newer than the server's copy, else the copy.
    private static func newest(_ snapshot: BotGameSnapshot, services: BotGameServices) -> LocalGame? {
        let now = services.time.now()
        if snapshot.end == nil, let journal = services.outbox.store.journal(snapshot.ref),
            journal.isNewer(than: snapshot.rev),
            let game = LocalGame(snapshot, journal: journal, at: now)
        {
            return game
        }
        return LocalGame(snapshot, at: now)
    }

    /// Goes on from the disk, unless this screen knows more.
    private func takeNewest() {
        guard let newest = Self.newest(snapshot, services: services), newest.rev >= game.rev,
            newest.hasEnded || !game.hasEnded
        else { return }
        game = newest
    }

    private var now: Milliseconds { services.time.now() }
    private var store: any BotGameStore { services.outbox.store }
    private var canAct: Bool { isStarted && !isInAnotherWindow && !game.hasEnded }

    // MARK: Screen

    public func start() {
        guard !isStarted else { return }
        isStarted = true
        isInAnotherWindow = false
        isHidden = false
        services.outbox.claim(game.ref, for: self)
        takeNewest()
        if snapshot.end != nil { return store.remove(game.ref) }
        if game.hasEnded { return sendEnd() }
        save()
        sendCheckpoint()
        engineLease = services.engine.lease()
        openingTask = Task { [bot] in await bot.newGame() }
        scheduleDeadline()
        letBotMove()
    }

    public func stop() {
        guard isStarted else { return }
        if !isInAnotherWindow, !game.hasEnded { save() }
        sendCheckpoint()
        isStarted = false
        cancelAll()
        engineLease = nil
        services.outbox.release(game.ref, by: self)
    }

    /// While the app is out of sight the running clock stands still and the bot does not move.
    public func setHidden(_ hidden: Bool) {
        guard hidden != isHidden else { return }
        isHidden = hidden
        guard canAct else { return }
        if hidden {
            deadlineTask?.cancel()
            cancelReply()
            game.pause(at: now)
            save()
            sendCheckpoint()
        } else {
            game.resume(at: now)
            scheduleDeadline()
            letBotMove()
        }
    }

    /// Tries the engine again, or takes the game back from another window.
    public func retry() {
        guard isStarted else { return }
        if isInAnotherWindow {
            isInAnotherWindow = false
            services.outbox.claim(game.ref, for: self)
            game.resume(at: now)
            takeNewest()
            if game.hasEnded { return sendEnd() }
        }
        engineFailed = false
        scheduleDeadline()
        letBotMove()
    }

    func loseToAnotherWindow() {
        guard isStarted, !isInAnotherWindow else { return }
        cancelAll()
        if !game.hasEnded { save() }
        game.pause(at: now)
        isInAnotherWindow = true
        hint = nil
    }

    // MARK: The member

    public func play(_ move: UCIMove) {
        guard canAct else { return }
        let hadOffer = game.drawOfferPly != nil
        switch game.play(move.uci, by: game.human, at: now) {
        case .success(let played):
            hintTask?.cancel()
            afterMove(played, hadOffer: hadOffer)
            letBotMove()
        case .failure(.promotionNeeded):
            onEvent?(.promotionNeeded(from: move.from, to: move.to))
        case .failure(.illegal):
            onEvent?(.illegal(from: move.from, to: move.to))
        case .failure(.notYourTurn), .failure(.ended), .failure(.study):
            break
        }
    }

    /// "I'm Ready"
    public func endStudy() {
        guard canAct, game.isStudying else { return }
        game.endStudy()
        changed()
        letBotMove()
    }

    public func resign() {
        guard canAct else { return }
        game.resign(at: now)
        changed()
        announceEnd()
    }

    public func abort() {
        guard canAct, game.abort(at: now) else { return }
        changed()
        announceEnd()
    }

    /// Turns hints and undo on or off in a legend's game.
    public func setAssists(_ on: Bool) { allowsAssists = on || !snapshot.isLegend }

    /// Takes back the member's last move, and the reply when there is one.
    public func undo() {
        guard allowsAssists, canAct else { return }
        cancelReply()
        guard let removed = game.undo(at: now) else {
            letBotMove()
            return
        }
        drawTask?.cancel()
        hintTask?.cancel()
        changed(position: true)
        onEvent?(.tookBack(game.tookBack(removed)))
        letBotMove()
    }

    /// The next hint for the position: first the piece, then the move. After both, the move again, not counted.
    public func showHint() {
        guard allowsAssists, canAct, !game.isStudying, !game.isBotsTurn else { return }
        let game = game
        let fen = game.chess.fen
        let key = FEN.positionKey(fen)
        let level = BotHint.Progress.next(game.hintProgress, fen: fen)
        if let best = bestMoves[key] {
            show(BotHint(level: level ?? 2, position: game.chess, best: best), isNew: level != nil)
            return
        }
        hintTask?.cancel()
        hintTask = Task { [bot, openingTask] in
            await openingTask?.value
            do {
                let best = try await bot.bestMove(startFEN: game.startFEN, moves: game.uciMoves)
                guard !Task.isCancelled, canAct, self.game.chess.fen == fen, let best else { return }
                if bestMoves.count > 64 { bestMoves = [:] }
                bestMoves[key] = best
                show(BotHint(level: level ?? 2, position: game.chess, best: best), isNew: level != nil)
            } catch {
                if !Task.isCancelled, isStarted { engineFailed = true }
            }
        }
    }

    private func show(_ hint: BotHint?, isNew: Bool) {
        guard let hint else { return }
        self.hint = hint
        guard isNew else { return }
        game.countHint(hint.level)
        save()
        onEvent?(.hintShown(level: hint.level))
    }

    /// The bot answers after about two seconds.
    public func offerDraw() {
        guard canAct, game.canOfferDraw else { return }
        guard game.offerDraw() else {
            onEvent?(.drawTooSoon(pliesToWait: game.nextDrawOfferPly - game.ply))
            return
        }
        onEvent?(.drawOffered)
        save()
        let offer = game
        let answerAt = now + BotManners.drawAnswerDelay(random: services.random())
        drawTask?.cancel()
        drawTask = Task { [bot, time = services.time] in
            let evaluation = try? await bot.evaluation(startFEN: offer.startFEN, moves: offer.uciMoves)
            try? await time.sleep(max(0, answerAt - now))
            guard !Task.isCancelled, canAct, game.drawOfferPly == offer.ply else { return }
            game.answerDraw(accepted: BotManners.acceptsDraw(plies: game.moves.count, evaluation: evaluation), at: now)
            changed()
            announceEnd()
            if !game.hasEnded { announceDecline() }
        }
    }

    // MARK: The bot

    private func letBotMove() {
        guard canAct, !isHidden, !engineFailed, game.phase == .playing, game.isBotsTurn, replyTask == nil else {
            return
        }
        isThinking = true
        let position = game
        replyTask = Task { [bot, services, snapshot, openingTask] in
            await openingTask?.value
            do {
                let uci = try await bot.reply(
                    ref: position.ref, startFEN: position.startFEN, moves: position.uciMoves, elo: snapshot.botElo)
                try Task.checkCancellation()
                let delay = BotManners.thinkDelay(
                    random: services.random(), legalMoves: position.chess.legalUCIMoves.count,
                    remaining: position.clock == nil ? nil : position.clocks.remaining(position.bot, at: now))
                try await services.time.sleep(delay)
                try Task.checkCancellation()
                replyTask = nil
                isThinking = false
                playForBot(uci)
            } catch {
                guard !Task.isCancelled else { return }
                replyTask = nil
                isThinking = false
                engineFailed = true
            }
        }
    }

    /// Plays the engine's move, or the first legal one when it is not playable.
    private func playForBot(_ uci: String?) {
        guard canAct else { return }
        let hadOffer = game.drawOfferPly != nil
        var played = game.play(uci ?? "", by: game.bot, at: now)
        if case .failure = played, let first = game.chess.legalUCIMoves.first {
            played = game.play(first.uci, by: game.bot, at: now)
        }
        if case .success(let result) = played { afterMove(result, hadOffer: hadOffer) }
    }

    private func afterMove(_ played: LocalGame.Played, hadOffer: Bool) {
        changed(position: true)
        if case .move(let move) = played { onEvent?(.moved(move)) }
        announceEnd()
        // A move made while an offer stands is the bot's no.
        if hadOffer, !game.hasEnded { announceDecline() }
    }

    private func cancelReply() {
        replyTask?.cancel()
        replyTask = nil
        isThinking = false
    }

    private func cancelAll() {
        cancelReply()
        for task in [hintTask, drawTask, deadlineTask] { task?.cancel() }
    }

    // MARK: Changes

    /// After every change of the game: save it, set the timer, send what is due.
    private func changed(position: Bool = false) {
        if position || game.hasEnded { hint = nil }
        if game.hasEnded { cancelAll() }
        save()
        scheduleDeadline()
        if game.hasEnded {
            sendEnd()
        } else if game.moves.count - checkpointPlies >= Self.checkpointEvery {
            sendCheckpoint()
        }
    }

    private func announceEnd() {
        if let end = game.end { onEvent?(.ended(end)) }
    }

    private func announceDecline() {
        onEvent?(.drawDeclined(pliesToWait: max(0, game.nextDrawOfferPly - game.ply)))
    }

    private func scheduleDeadline() {
        deadlineTask?.cancel()
        guard canAct, !isHidden, let deadline = game.nextDeadline else { return }
        let slack = game.isStudying ? 0 : Self.flagSlack
        deadlineTask = Task { [time = services.time] in
            try? await time.sleep(max(0, deadline - now) + slack)
            guard !Task.isCancelled, canAct else { return }
            guard game.tick(at: now) else { return scheduleDeadline() }
            changed()
            announceEnd()
            letBotMove()
        }
    }

    // MARK: Saving and sending

    private func save() {
        guard !isInAnotherWindow else { return }
        var journal = game.journal(at: now)
        journal.deviceGame = snapshot.isOnServer ? nil : snapshot
        store.save(journal, for: game.ref)
    }

    private func sendCheckpoint() {
        guard snapshot.isOnServer, !isInAnotherWindow, !game.hasEnded, game.rev > checkpointRev else { return }
        checkpointRev = game.rev
        checkpointPlies = game.moves.count
        Task { [services, ref = game.ref, checkpoint = game.checkpoint] in await services.checkpoint(ref, checkpoint) }
    }

    /// Sends the end. A game that fails to go stays in the outbox.
    private func sendEnd() {
        guard snapshot.isOnServer else {
            store.remove(game.ref)
            return
        }
        guard !isSendingEnd, store.journal(game.ref)?.completeAcked != true, let completion = game.completion else {
            return
        }
        #if DEBUG
            checkBeforeSending(completion)
        #endif
        isSendingEnd = true
        Task { [services, ref = game.ref, journal = game.journal(at: now)] in
            let delivery = await services.outbox.deliver(completion, of: ref)
            isSendingEnd = false
            switch delivery {
            case .saved:
                // Kept until the server's own ended game is shown: a copy read before the end must not revive it.
                var answered = journal
                answered.completeAcked = true
                services.outbox.store.save(answered, for: ref)
            case .refused:
                services.outbox.store.remove(ref)
                await refresh()
            case .failed:
                break
            }
        }
    }

    #if DEBUG
        /// The server refuses an end that is not true. How much time the bot had left only the server can say.
        private func checkBeforeSending(_ completion: BotGameCompletion) {
            do {
                try BotGameCheck(startFEN: game.startFEN, human: game.human, clock: game.clock).check(completion)
            } catch .timeLeft {
                return
            } catch {
                assertionFailure("The server will refuse the end of this game: \(error)")
            }
        }
    #endif

    /// Sends an end that is still waiting. Call it when the network returns.
    public func connectionReturned() {
        if isStarted, !isInAnotherWindow, game.hasEnded, snapshot.end == nil { sendEnd() }
    }

    /// Reads the server's copy and shows it when it is newer or over. Call it when the server refused something, such
    /// as a new game made from this one.
    public func refresh() async {
        guard snapshot.isOnServer, isStarted, !isInAnotherWindow, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        guard let fresh = await services.fetch(game.ref), isStarted, !isInAnotherWindow else { return }
        let isOver = fresh.end != nil
        guard isOver ? !game.hasEnded : (!game.hasEnded && fresh.rev > game.rev), let newer = LocalGame(fresh, at: now)
        else {
            return
        }
        cancelAll()
        hint = nil
        snapshot = fresh
        game = newer
        if isOver { store.remove(game.ref) } else { save() }
        checkpointRev = fresh.rev
        checkpointPlies = fresh.moves.count
        onEvent?(.reloaded)
        scheduleDeadline()
        letBotMove()
    }
}
