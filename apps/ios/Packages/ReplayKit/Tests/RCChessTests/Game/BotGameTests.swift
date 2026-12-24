import Foundation
import Testing

@testable import RCChess

/// Journals in memory.
final class MemoryStore: BotGameStore {
    private let files = Mutex<[String: Data]>([:])

    func journal(_ ref: String) -> BotGameJournal? {
        files.withLock { $0[ref] }.flatMap { try? JSONDecoder().decode(BotGameJournal.self, from: $0) }
    }
    func save(_ journal: BotGameJournal, for ref: String) {
        let data = try? JSONEncoder().encode(journal)
        files.withLock { $0[ref] = data }
    }
    func remove(_ ref: String) { files.withLock { $0[ref] = nil } }
    func refs() -> [String] { files.withLock { $0.keys.sorted() } }
    func write(_ text: String, for ref: String) { files.withLock { $0[ref] = Data(text.utf8) } }
}

/// Plays the given replies, then the first legal move. `nodes` tells the kinds of search apart.
final class FakeEngine: EngineProtocol {
    struct State {
        var replies: [String] = []
        var best = "g1f3"
        var evaluation = 0
        var fails = false
        var replySearches = 0
        var hintSearches = 0
        var newGames = 0
        var leases = 0
    }
    let state: Mutex<State>

    init(replies: [String] = [], best: String = "g1f3", evaluation: Int = 0, fails: Bool = false) {
        state = Mutex(State(replies: replies, best: best, evaluation: evaluation, fails: fails))
    }

    func newGame() async { state.withLock { $0.newGames += 1 } }
    func lease() -> EngineLease {
        state.withLock { $0.leases += 1 }
        return EngineLease { [weak self] in self?.state.withLock { $0.leases -= 1 } }
    }
    func stop() {}

    func search(_ search: EngineSearch) async throws -> [EngineLine] {
        if state.withLock(\.fails) { throw EngineError.unavailable }
        let line: (String, Int) = state.withLock { state in
            if search.nodes == nil {
                state.hintSearches += 1
                return (state.best, 0)
            }
            if search.nodes == 20_000 { return (state.best, state.evaluation) }
            state.replySearches += 1
            if !state.replies.isEmpty { return (state.replies.removeFirst(), 0) }
            let chess = try? ChessRules.replay(startFEN: search.startFEN, moves: search.moves).chess
            return (chess?.legalUCIMoves.first?.uci ?? "", 0)
        }
        return [EngineLine(uci: line.0, score: .centipawns(line.1), depth: 1)]
    }
}

/// One game with everything around it.
@MainActor
final class BotRig {
    let time: ManualTime
    let store: MemoryStore
    let engine: FakeEngine
    let outbox: BotGameOutbox
    let game: BotGame
    var events: [BotGameEvent] = []
    let sent = Mutex<[BotGameCompletion]>([])
    let checkpoints = Mutex<[BotGameCheckpoint]>([])
    let answer: Mutex<BotGameDelivery>
    let server: Mutex<BotGameSnapshot?>

    init(
        _ snapshot: BotGameSnapshot = botSnapshot(), engine: FakeEngine = FakeEngine(),
        store: MemoryStore = MemoryStore(),
        time: ManualTime = ManualTime(startTime + 1_000), outbox: BotGameOutbox? = nil,
        answer: BotGameDelivery = .saved,
        server: BotGameSnapshot? = nil
    ) throws {
        (self.time, self.store, self.engine) = (time, store, engine)
        self.answer = Mutex(answer)
        self.server = Mutex(server)
        let outbox =
            outbox
            ?? BotGameOutbox(store: store, time: time.time) { [sent, answer = self.answer] _, completion in
                sent.withLock { $0.append(completion) }
                return answer.withLock { $0 }
            }
        self.outbox = outbox
        let services = BotGameServices(
            engine: engine, outbox: outbox, time: time.time, random: { 0 },
            checkpoint: { [checkpoints] _, checkpoint in checkpoints.withLock { $0.append(checkpoint) } },
            fetch: { [server = self.server] _ in server.withLock { $0 } })
        game = try #require(BotGame(snapshot, services: services))
        game.onEvent = { [weak self] in self?.events.append($0) }
        game.start()
    }

    var moves: String { game.game.uciMoves.joined(separator: " ") }
    var journal: BotGameJournal? { store.journal("cbot1") }

    func play(_ uci: String) throws { game.play(try #require(UCIMove(uci))) }

    /// Waits for the engine, then for the think delay, until the bot has moved.
    func botReplies() async {
        let count = game.game.moves.count
        await eventually("the bot waits") { game.isThinking && time.pending.contains { $0 <= 1_000 } }
        time.advance(1_000)
        await eventually("the bot moves") { game.game.moves.count > count || game.game.hasEnded }
    }
}

/// apps/web/features/game/local/useLocalGame.test.ts
@MainActor
@Suite struct BotGameTests {
    @Test func theBotRepliesAfterItsThinkDelay() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        #expect(!rig.game.isThinking)
        try rig.play("e2e4")
        #expect(rig.moves == "e2e4" && rig.journal?.moves.count == 1 && rig.game.isThinking)
        await eventually { rig.time.pending.contains(450) }
        rig.time.advance(449)
        #expect(rig.moves == "e2e4")
        rig.time.advance(1)
        await eventually { rig.moves == "e2e4 e7e5" }
        #expect(!rig.game.isThinking && rig.game.game.clocks.run == .white)
        #expect(rig.journal?.rev == 2 && rig.journal?.moves.count == 2)
        #expect(rig.events.count == 2)
        #expect(rig.engine.state.withLock(\.newGames) == 1 && rig.engine.state.withLock(\.leases) == 1)
        rig.game.stop()
    }

    @Test func theBotStartsAndABadAnswerBecomesALegalMove() async throws {
        let rig = try BotRig(botSnapshot(.black), engine: FakeEngine(replies: ["e2e5"]))
        await rig.botReplies()
        #expect(rig.moves == "a2a3" && rig.game.game.chess.turn == .black)
        rig.game.stop()
    }

    @Test func hintsNameThePieceThenTheMove() async throws {
        let rig = try BotRig()
        rig.game.showHint()
        await eventually { rig.game.hint != nil }
        #expect(rig.game.hint?.text == "Hint 1 of 2: look at your knight." && rig.game.hint?.arrow == nil)
        rig.game.showHint()
        #expect(rig.game.hint?.text == "Hint 2 of 2: play Nf3." && rig.game.hint?.arrow == UCIMove("g1f3"))
        rig.game.showHint()
        #expect(rig.engine.state.withLock(\.hintSearches) == 1, "one search per position")
        #expect(rig.game.game.assists.hints == 2 && rig.journal?.assists.hints == 2)
        #expect(rig.events == [.hintShown(level: 1), .hintShown(level: 2)])
        try rig.play("g1f3")
        #expect(rig.game.hint == nil)
        rig.game.stop()
    }

    @Test func undoOnYourTurn() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await rig.botReplies()
        let rev = rig.game.game.rev
        rig.game.undo()
        #expect(rig.moves == "" && rig.events.last == .tookBack("Took back 1.e4 and 1…e5."))
        #expect(rig.game.game.assists.undos == 1 && rig.game.game.rev > rev && !rig.game.isThinking)
        rig.game.stop()
    }

    @Test func undoWhileTheBotThinksDropsItsReply() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await eventually { rig.time.pending.contains(450) }
        rig.game.undo()
        #expect(rig.moves == "" && !rig.game.isThinking && rig.events.last == .tookBack("Took back 1.e4."))
        await eventually("the reply is cancelled") { rig.time.pending.isEmpty }
        rig.game.stop()
    }

    @Test func resigningSendsTheEndOnce() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.game.resign()
        let end = try #require(rig.game.game.end)
        #expect(end.method == .resignation && end.winner == .black && rig.events.last == .ended(end))
        await eventually { rig.journal?.completeAcked == true }
        #expect(rig.sent.withLock { $0.map(\.moves) } == [["e2e4", "e7e5"]])
        #expect(rig.journal?.pendingComplete?.method == .resignation, "kept until the server's ended game is shown")
        rig.game.resign()
        try rig.play("d2d4")
        #expect(rig.moves == "e2e4 e7e5" && rig.sent.withLock(\.count) == 1)
        rig.game.stop()
    }

    @Test func anEndThatCannotBeSentWaits() async throws {
        let failing = try BotRig(answer: .failed)
        failing.game.abort()
        for (tries, pause) in [(1, 1_000), (2, 4_000), (3, 15_000)] {
            await eventually("try \(tries)") {
                failing.sent.withLock(\.count) == tries && failing.time.pending == [pause]
            }
            failing.time.advance(pause)
        }
        await eventually { failing.sent.withLock(\.count) == 4 }
        #expect(failing.journal?.pendingComplete?.result == .aborted && failing.journal?.completeAcked == false)
        failing.game.stop()
        failing.answer.withLock { $0 = .saved }
        #expect(await failing.outbox.flush().sent == ["cbot1"])
        #expect(failing.journal == nil)

        let refused = try BotRig(answer: .refused)
        refused.game.abort()
        await eventually { refused.sent.withLock(\.count) == 1 && refused.journal == nil }
        refused.game.stop()
    }

    @Test func mateByTheMember() async throws {
        let rig = try BotRig(botSnapshot(.black), engine: FakeEngine(replies: ["f2f3", "g2g4"]))
        await rig.botReplies()
        try rig.play("e7e5")
        await rig.botReplies()
        try rig.play("d8h4")
        await eventually { !rig.sent.withLock(\.isEmpty) }
        #expect(rig.sent.withLock { $0.first?.method == .checkmate && $0.first?.result == .black })
        rig.game.stop()
    }

    // MARK: Draws

    @Test func theBotDeclinesADrawEarly() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        rig.game.offerDraw()
        #expect(rig.game.game.drawOfferPly == nil && rig.events.isEmpty, "offers need two moves")
        try rig.play("e2e4")
        await rig.botReplies()
        rig.game.offerDraw()
        #expect(rig.game.game.drawOfferPly == 2 && rig.events.last == .drawOffered)
        await eventually { rig.time.pending.contains(1_500) }
        rig.time.advance(1_499)
        #expect(rig.game.game.drawOfferPly == 2)
        rig.time.advance(1)
        await eventually { rig.game.game.drawOfferPly == nil }
        #expect(rig.events.last == .drawDeclined(pliesToWait: 4) && rig.game.game.nextDrawOfferPly == 6)
        rig.game.offerDraw()
        #expect(rig.events.last == .drawTooSoon(pliesToWait: 4))
        rig.game.stop()
    }

    @Test func aMoveAnswersAnOpenOffer() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5", "g8f6"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.game.offerDraw()
        try rig.play("d2d4")
        #expect(rig.game.game.drawOfferPly == nil && rig.events.last == .drawDeclined(pliesToWait: 3))
        let count = rig.events.count
        await rig.botReplies()
        rig.time.advance(3_000)
        try await Task.sleep(for: .milliseconds(20))
        #expect(rig.events.count == count + 1, "only the bot's move; the late answer adds nothing")
        rig.game.stop()
    }

    /// Sixty moves without an end, a check or a repetition.
    func quietLine() throws -> [String] {
        for seed in 1..<500 as Range<UInt32> {
            var (dice, chess) = (BotDice(seed: seed), Chess())
            var line: [String] = []
            while line.count < 60 {
                let move = dice.pick(chess.legalUCIMoves).uci
                _ = chess.play(uci: move)
                if chess.isGameOver || chess.isThreefoldRepetition || chess.isCheck { break }
                line.append(move)
            }
            if line.count == 60 { return line }
        }
        throw LocalGame.Refusal.illegal
    }

    @Test func theBotAcceptsALevelDrawAfterSixtyMoves() async throws {
        let line = try quietLine()
        let store = MemoryStore()
        store.save(
            BotGameJournal(rev: 60, moves: line, clocksMs: [], startedAt: startTime, updatedAt: startTime), for: "cbot1"
        )
        let rig = try BotRig(engine: FakeEngine(evaluation: 12), store: store)
        #expect(rig.game.game.moves.count == 60)
        rig.game.offerDraw()
        await eventually { rig.time.pending.contains(1_500) }
        rig.time.advance(1_500)
        await eventually { rig.game.game.end?.method == .agreement }
        await eventually { rig.sent.withLock { $0.first?.result == .draw } }
        rig.game.stop()
    }

    // MARK: Clocks, background, disk

    @Test func theMembersFlagFalls() async throws {
        var snapshot = botSnapshot(moves: "e2e4 e7e5", clocks: [600_000, 600_000])
        snapshot.remaining = Clocks(white: 1_000, black: 600_000, at: 0)
        let rig = try BotRig(snapshot)
        #expect(rig.game.game.clocks.run == .white)
        await eventually { rig.time.pending == [1_020] }
        rig.time.advance(1_020)
        await eventually { rig.game.game.end?.method == .timeout }
        #expect(rig.game.game.end?.winner == .black)
        await eventually { rig.sent.withLock { $0.first?.method == .timeout } }
        rig.game.stop()
    }

    @Test func theBackgroundCostsNoTime() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5", "b8c6"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.time.advance(3_000)
        let left = rig.game.game.shown(at: rig.time.now).remaining(.white, at: rig.time.now)
        rig.game.setHidden(true)
        await eventually("a checkpoint is sent") { rig.checkpoints.withLock { $0.last?.rev == 2 } }
        #expect(rig.journal?.running == .init(side: .white, ply: 2, ms: left))
        rig.time.advance(60_000)
        rig.game.setHidden(false)
        #expect(rig.game.game.clocks.remaining(.white, at: rig.time.now) == left)

        try rig.play("g1f3")
        await eventually { rig.time.pending.contains(450) }
        rig.game.setHidden(true)
        await eventually("no bot move while hidden") { rig.time.pending.isEmpty }
        let bot = rig.game.game.shown(at: rig.time.now).remaining(.black, at: rig.time.now)
        rig.time.advance(5_000)
        #expect(rig.moves == "e2e4 e7e5 g1f3" && !rig.game.isThinking)
        rig.game.setHidden(false)
        #expect(rig.game.game.clocks.remaining(.black, at: rig.time.now) == bot)
        await rig.botReplies()
        #expect(
            rig.moves == "e2e4 e7e5 g1f3 g8f6" || rig.moves == "e2e4 e7e5 g1f3 b8c6" || rig.game.game.moves.count == 4)
        rig.game.stop()
    }

    @Test func aRestartOfTheAppGivesNoTimeBack() async throws {
        let clock = ClockSetting(initialSeconds: 900, incrementSeconds: 10)
        let rig = try BotRig(botSnapshot(clock: clock), engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.time.advance(9_000)
        rig.game.setHidden(true)
        let left = try #require(rig.journal?.running?.ms)
        #expect(left == 891_000)
        rig.time.advance(20_000)
        // The checkpoint made the server as new as the journal; the journal still knows the running clock.
        var server = botSnapshot(clock: clock, rev: 2, moves: "e2e4 e7e5", clocks: [900_000, 900_000])
        server.remaining = Clocks(white: 900_000, black: 900_000, at: 0)
        let again = try BotRig(server, store: rig.store, time: rig.time)
        #expect(again.game.game.clocks.run == .white && again.game.game.clocks.white == left)
        again.game.stop()
    }

    @Test func aCheckpointEveryTenMoves() async throws {
        let rig = try BotRig()
        for _ in 0..<5 {
            try rig.play(try #require(rig.game.game.chess.legalUCIMoves.first).uci)
            await rig.botReplies()
        }
        await eventually { !rig.checkpoints.withLock(\.isEmpty) }
        rig.game.stop()
        try await Task.sleep(for: .milliseconds(20))
        #expect(rig.checkpoints.withLock { $0.map(\.rev) } == [10], "and none when nothing changed")
    }

    @Test func theNewerCopyWins() async throws {
        let store = MemoryStore()
        store.save(
            BotGameJournal(
                rev: 4, moves: ["e2e4", "e7e5", "g1f3", "b8c6"], clocksMs: [600_000, 600_000, 598_000, 597_000],
                startedAt: startTime, assists: BotAssists(hints: 2, undos: 1), updatedAt: startTime), for: "cbot1")
        let rig = try BotRig(store: store)
        #expect(rig.moves == "e2e4 e7e5 g1f3 b8c6" && rig.game.game.assists == BotAssists(hints: 2, undos: 1))
        await eventually("the server hears of it at once") { rig.checkpoints.withLock { $0.first?.rev == 4 } }
        rig.game.stop()

        let older = MemoryStore()
        older.save(
            BotGameJournal(rev: 1, moves: ["d2d4"], clocksMs: [600_000], startedAt: startTime, updatedAt: startTime),
            for: "cbot1")
        let other = try BotRig(botSnapshot(rev: 3, moves: "e2e4 e7e5", clocks: [600_000, 600_000]), store: older)
        #expect(other.moves == "e2e4 e7e5" && older.journal("cbot1")?.rev == 3)
        other.game.stop()
    }

    @Test func anEndOnTheDiskIsShownAndSent() async throws {
        var ended = try #require(LocalGame(botSnapshot(), at: startTime))
        _ = ended.play("e2e4", by: .white, at: startTime)
        ended.resign(at: startTime + 5)
        let store = MemoryStore()
        store.save(ended.journal(at: startTime + 5), for: "cbot1")
        let rig = try BotRig(store: store)
        #expect(rig.game.game.end == ended.end)
        await eventually { store.journal("cbot1")?.completeAcked == true }
        #expect(rig.sent.withLock { $0 } == [ended.completion].compactMap(\.self))
        rig.game.stop()
        rig.game.start()
        try await Task.sleep(for: .milliseconds(20))
        #expect(rig.sent.withLock(\.count) == 1, "an answered end is not sent again")
        rig.game.stop()

        let over = LocalGameEnd(winner: .black, method: .resignation, ply: 1, at: startTime)
        store.save(
            BotGameJournal(rev: 9, moves: ["d2d4"], clocksMs: [600_000], startedAt: 1, updatedAt: 2), for: "cbot1")
        let server = try BotRig(botSnapshot(moves: "e2e4", end: over), store: store)
        #expect(server.game.game.end == over && server.moves == "e2e4" && store.refs().isEmpty, "the server's end wins")
        #expect(!server.game.isThinking && server.sent.withLock(\.isEmpty))
        server.game.stop()
    }

    @Test func theNewestWindowHasTheGame() async throws {
        let one = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        try one.play("e2e4")
        one.time.advance(10)
        let two = try BotRig(
            engine: FakeEngine(replies: ["e7e5", "b8c6"]), store: one.store, time: one.time, outbox: one.outbox)
        #expect(one.game.isInAnotherWindow && !one.game.isThinking && two.moves == "e2e4")
        await two.botReplies()
        #expect(two.moves == "e2e4 e7e5" && one.moves == "e2e4")
        try one.play("g1f3")
        #expect(one.moves == "e2e4")
        one.game.retry()
        #expect(!one.game.isInAnotherWindow && two.game.isInAnotherWindow && one.moves == "e2e4 e7e5")
        try one.play("g1f3")
        #expect(one.moves == "e2e4 e7e5 g1f3")
        one.game.stop()
        two.game.stop()
    }

    @Test func retryAfterAnEngineFailure() async throws {
        let rig = try BotRig(botSnapshot(.black), engine: FakeEngine(fails: true))
        await eventually { rig.game.engineFailed }
        #expect(!rig.game.isThinking && rig.moves == "")
        rig.engine.state.withLock { $0.fails = false }
        rig.game.retry()
        #expect(!rig.game.engineFailed)
        await rig.botReplies()
        #expect(rig.game.game.moves.count == 1)
        rig.game.stop()
    }

    @Test func theServersCopyAfterARefusal() async throws {
        let rig = try BotRig(engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.server.withLock { $0 = botSnapshot(rev: 1, moves: "d2d4", clocks: [600_000]) }
        await rig.game.refresh()
        #expect(rig.moves == "e2e4 e7e5", "older")
        rig.server.withLock { $0 = botSnapshot(rev: 7, moves: "d2d4 d7d5", clocks: [600_000, 600_000]) }
        await rig.game.refresh()
        #expect(rig.moves == "d2d4 d7d5" && rig.events.last == .reloaded)
        let over = LocalGameEnd(winner: .black, method: .resignation, ply: 1, at: startTime)
        rig.server.withLock { $0 = botSnapshot(rev: 1, moves: "e2e4", end: over) }
        await rig.game.refresh()
        #expect(rig.game.game.end == over && rig.journal == nil)
        rig.game.stop()
        rig.game.start()
        #expect(rig.game.game.end == over && rig.sent.withLock(\.isEmpty))
        rig.game.stop()
    }

    // MARK: Legends, games on this device

    @Test func aLegendsGame() async throws {
        var snapshot = botSnapshot(.black)
        (snapshot.isLegend, snapshot.study) = (true, 30_000)
        let rig = try BotRig(snapshot)
        #expect(rig.game.game.isStudying && !rig.game.allowsAssists && !rig.game.isThinking)
        await eventually { rig.time.pending == [30_000] }
        rig.time.advance(30_000)
        await rig.botReplies()
        try rig.play("e7e5")
        rig.game.undo()
        #expect(rig.game.game.moves.count == 2, "undo is off")
        rig.game.setAssists(true)
        rig.game.undo()
        #expect(rig.game.game.moves.count == 1)
        rig.game.stop()

        let ready = try BotRig(snapshot)
        ready.game.endStudy()
        #expect(ready.game.game.phase == .playing && ready.game.isThinking)
        ready.game.stop()
    }

    @Test func aGameOnThisDeviceOnlySendsNothing() async throws {
        var snapshot = botSnapshot()
        snapshot.isOnServer = false
        let rig = try BotRig(snapshot, engine: FakeEngine(replies: ["e7e5"]))
        try rig.play("e2e4")
        await rig.botReplies()
        rig.game.setHidden(true)
        rig.game.stop()
        #expect(rig.outbox.unfinishedDeviceGames == [snapshot], "it can be opened again")
        let again = try BotRig(snapshot, store: rig.store, time: rig.time, outbox: rig.outbox)
        #expect(again.moves == "e2e4 e7e5")
        again.game.resign()
        try await Task.sleep(for: .milliseconds(20))
        #expect(rig.store.refs().isEmpty && rig.sent.withLock(\.isEmpty) && rig.checkpoints.withLock(\.isEmpty))
        again.game.stop()
    }
}

/// apps/web/features/game/local/support.test.ts
@MainActor
@Suite struct BotGameOutboxTests {
    let day = 86_400_000

    func journal(ended: Bool = false, answered: Bool = false, updatedAt: Milliseconds = 2) -> BotGameJournal {
        let completion = BotGameCompletion(
            rev: 9, moves: ["f2f3", "e7e5", "g2g4", "d8h4"], clocksMs: [], result: .black, method: .checkmate,
            assists: BotAssists(), endedAtClient: 5)
        return BotGameJournal(
            rev: 3, moves: ["e2e4", "e7e5"], clocksMs: [600_000, 600_000], startedAt: 1, assists: BotAssists(hints: 1),
            updatedAt: updatedAt, pendingComplete: ended ? completion : nil, completeAcked: answered)
    }

    @Test func flushing() async throws {
        let store = MemoryStore()
        for ref in ["ok", "gone", "later"] { store.save(journal(ended: true), for: ref) }
        store.save(journal(ended: true, answered: true), for: "done")
        store.save(journal(updatedAt: 99 * day), for: "live")
        store.save(journal(updatedAt: 92 * day), for: "stale")
        store.write("[]", for: "junk")
        let sent = Mutex<[String]>([])
        let outbox = BotGameOutbox(store: store, time: ManualTime(100 * day).time) { ref, _ in
            sent.withLock { $0.append(ref) }
            return ref == "gone" ? .refused : ref == "later" ? .failed : .saved
        }
        async let twice = outbox.flush()
        let result = await outbox.flush()
        #expect(await twice == result, "a second call joins the first")
        #expect(sent.withLock { $0.sorted() } == ["gone", "later", "ok"])
        #expect(result.sent == ["ok"] && result.refused == ["gone"] && result.kept == ["later"])
        #expect(result.pruned == ["done", "junk", "stale"] && store.refs() == ["later", "live"])
    }

    @Test func aGameOnTheScreenSendsItsOwnEnd() async throws {
        let rig = try BotRig(answer: .failed)
        rig.game.abort()
        await eventually { rig.sent.withLock(\.count) == 1 }
        #expect(await rig.outbox.flush().kept == ["cbot1"])
        #expect(rig.sent.withLock(\.count) == 1)
        rig.answer.withLock { $0 = .saved }
        rig.time.advance(1_000)
        await eventually { rig.journal?.completeAcked == true }
        #expect(await rig.outbox.flush().kept == ["cbot1"], "kept while the game is open")
        rig.game.stop()
        #expect(await rig.outbox.flush().pruned == ["cbot1"])
    }

    @Test func finalStatuses() {
        for status in [403, 404, 409, 422] { #expect(BotGameDelivery(status: status) == .refused) }
        for status in [nil, 0, 401, 402, 429, 500, 503] { #expect(BotGameDelivery(status: status) == .failed) }
        #expect(BotGameDelivery(status: 200) == .saved)
    }

    @Test func files() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "bot-games-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = BotGameFiles(folder: folder)
        #expect(files.refs().isEmpty && files.journal("g1") == nil)
        files.save(journal(ended: true), for: "g1")
        files.save(journal(), for: "../g/2")
        #expect(files.refs() == ["../g/2", "g1"] && files.journal("g1") == journal(ended: true))
        #expect(files.journal("../g/2") == journal())
        try Data("{not json".utf8).write(to: folder.appending(path: "bad.json"))
        #expect(files.refs().contains("bad") && files.journal("bad") == nil)
        files.remove("g1")
        #expect(files.journal("g1") == nil)
        // A folder that cannot be made: nothing is saved and nothing fails.
        let blocked = BotGameFiles(folder: folder.appending(path: "bad.json/inside"))
        blocked.save(journal(), for: "g1")
        #expect(blocked.journal("g1") == nil && blocked.refs().isEmpty)
    }

    @Test func theDevicesTimeIsNow() {
        let time = BotGameTime.device
        #expect(abs(time.now() - Milliseconds(Date().timeIntervalSince1970 * 1000)) < 1_000)
    }
}
