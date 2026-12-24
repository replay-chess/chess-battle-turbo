import CRCEngine
import Foundation
import RCChess
import RCTestSupport
import Testing
import os

@testable import RCEngine

let startFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

/// The real engine behind the actor.
@Suite struct ChessEngineTests {
    let engine = ChessEngine()

    @Test func theBotLadderBelongsToThisEngine() { #expect(EngineVersion.current == BotLadder.engineVersion) }

    @Test func theSameMovesOnEveryPlatform() {
        var nodes: UInt64 = 0
        #expect(rc_engine_bench(&nodes) == RC_BENCH_SIGNATURE && nodes == RC_BENCH_NODES)
    }

    /// Our rules in Swift and the engine's rules in C count the same moves.
    @Test func bothMoveGeneratorsAgree() throws {
        let core = try #require(rc_engine_new(1))
        defer { rc_engine_free(core) }
        for (fen, depth) in [
            (startFEN, 3), ("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 3),
            ("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 4),
            ("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 3),
            ("rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 3),
        ] {
            let chess = try Chess(fen: fen)
            #expect(UInt64(chess.perft(depth)) == rc_engine_perft(core, fen, Int32(depth)), "\(fen)")
        }
    }

    @Test func findsMates() async throws {
        let mate = try await engine.search(EngineSearch(startFEN: "6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1", nodes: 20_000))
        #expect(mate.first?.uci == "e1e8" && mate.first?.score == .mate(1))
        // 1.f3 e5 2.g4: Black, who is to move, mates. The score is Black's.
        let fools = try await engine.search(
            EngineSearch(startFEN: startFEN, moves: ["f2f3", "e7e5", "g2g4"], nodes: 20_000))
        #expect(fools.first?.uci == "d8h4" && fools.first?.score == .mate(1))
    }

    @Test func linesAreOrderedAndLegal() async throws {
        let moves = ["e2e4", "e7e5", "g1f3"]
        let lines = try await engine.search(EngineSearch(startFEN: startFEN, moves: moves, nodes: 5_000, multiPV: 4))
        let legal = try ChessRules.replay(startFEN: startFEN, moves: moves).chess.legalUCIMoves.map(\.uci)
        #expect(lines.count == 4 && Set(lines.map(\.uci)).count == 4 && lines.allSatisfy { legal.contains($0.uci) })
        let scores = lines.compactMap { line -> Int? in
            if case .centipawns(let score) = line.score { score } else { nil }
        }
        #expect(scores == scores.sorted(by: >) && lines.allSatisfy { $0.depth > 0 })
    }

    @Test func noMoveAndBadInput() async throws {
        #expect(try await engine.search(EngineSearch(startFEN: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", nodes: 100)).isEmpty)
        func error(_ search: EngineSearch) async -> EngineError? {
            do {
                _ = try await engine.search(search)
                return nil
            } catch { return error as? EngineError }
        }
        #expect(await error(EngineSearch(startFEN: "no", nodes: 100)) == .invalidPosition)
        #expect(await error(EngineSearch(startFEN: startFEN, moves: ["e2e5"], nodes: 100)) == .illegalMoves)
        #expect(await error(EngineSearch(startFEN: startFEN)) == .invalidArgument, "no limit")
        #expect(await error(EngineSearch(startFEN: startFEN, nodes: 100, multiPV: 5)) == .invalidArgument)
        #expect(try await engine.search(EngineSearch(startFEN: startFEN, nodes: 100)).count == 1, "it still works")
    }

    /// A node limit gives the same answer each time once the hash is clear.
    @Test func newGameClearsTheHash() async throws {
        let search = EngineSearch(startFEN: startFEN, moves: ["e2e4", "c7c5"], nodes: 3_000, multiPV: 4)
        let first = try await engine.search(search)
        await engine.newGame()
        let second = try await engine.search(search)
        #expect(first == second)
    }

    @Test func aLongSearchEndsAtTheLimitWithItsBestMove() async throws {
        var limits = ChessEngine.Limits()
        limits.search = .milliseconds(200)
        let engine = ChessEngine(limits: limits) { ChalCore() }
        let lines = try await engine.search(EngineSearch(startFEN: startFEN, moveTime: .seconds(60)))
        #expect(lines.count == 1 && lines[0].depth > 0)
    }

    @Test func stopEndsTheSearchThatRuns() async throws {
        let search = Task { try await engine.search(EngineSearch(startFEN: startFEN, nodes: 1_000_000_000)) }
        // Without a running search a stop does nothing, so send it until the search is over.
        let stopping = Task {
            while !Task.isCancelled {
                engine.stop()
                try? await Task.sleep(for: .milliseconds(5))
            }
        }
        let lines = try await search.value
        stopping.cancel()
        #expect(lines.count <= 1)
    }

    @Test func cancellingEndsTheSearchAndTheNextOneRuns() async throws {
        for wait in [0, 1, 20] {
            let search = Task { try await engine.search(EngineSearch(startFEN: startFEN, nodes: 1_000_000_000)) }
            try await Task.sleep(for: .milliseconds(wait))
            search.cancel()
            await #expect(throws: CancellationError.self) { try await search.value }
        }
        #expect(try await engine.search(EngineSearch(startFEN: startFEN, nodes: 1_000)).count == 1)
    }

    @Test func manySearchesAtOnceWaitForEachOther() async throws {
        let counts = try await withThrowingTaskGroup(of: Int.self) { group in
            for index in 1...12 {
                group.addTask {
                    try await engine.search(
                        EngineSearch(startFEN: startFEN, nodes: UInt64(index) * 200, multiPV: index % 4 + 1)
                    ).count - (index % 4 + 1)
                }
            }
            return try await group.reduce(into: []) { $0.append($1) }
        }
        #expect(counts == Array(repeating: 0, count: 12))
    }

    /// Whole games between the bot and a player who moves at random. The server's check of a finished game accepts
    /// each.
    @Test func botGamesPassTheServersCheck() async throws {
        for index in 0..<4 {
            let human: Side = index % 2 == 0 ? .white : .black
            let snapshot = BotGameSnapshot(
                ref: "engine-test-\(index)", startFEN: startFEN, human: human, botElo: 400 + index * 600,
                clock: ClockSetting(initialSeconds: 60, incrementSeconds: 1))
            var time = 1_000_000
            var game = try #require(LocalGame(snapshot, at: time))
            let bot = BotEngine(engine)
            await bot.newGame()
            var random = SystemRandomNumberGenerator()
            while !game.hasEnded, game.moves.count < 120 {
                time += 250
                let move: String
                if game.isBotsTurn {
                    let reply = try await bot.reply(
                        ref: game.ref, startFEN: startFEN, moves: game.uciMoves, elo: snapshot.botElo)
                    move = try #require(reply)
                } else {
                    move = try #require(game.chess.legalUCIMoves.randomElement(using: &random)).uci
                }
                let played = game.play(move, by: game.isBotsTurn ? game.bot : human, at: time)
                #expect(throws: Never.self) { try played.get() }
            }
            if !game.hasEnded { game.resign(at: time) }
            let completion = try #require(game.completion)
            let check = BotGameCheck(startFEN: startFEN, human: human, clock: snapshot.clock, elapsed: time - 1_000_000)
            #expect(throws: Never.self) { try check.check(completion) }
        }
    }
}

/// An engine that hangs or fails on demand.
final class FakeCore: EngineCore {
    struct Script: Sendable {
        /// The search goes on until this is true and it was stopped.
        var reactsToStop = true
        var log: [String] = []
        var alive = 0
        var made = 0
    }
    typealias Shared = OSAllocatedUnfairLock<Script>

    private let shared: Shared
    private let stopped = OSAllocatedUnfairLock(initialState: false)
    private let number: Int

    init(_ shared: Shared) {
        self.shared = shared
        number = shared.withLock { script in
            script.alive += 1
            script.made += 1
            return script.made
        }
    }

    deinit { shared.withLock { $0.alive -= 1 } }

    func newGame() { shared.withLock { [number] in $0.log.append("\(number) new game") } }
    func stop() { stopped.withLock { $0 = true } }

    /// "slow" waits for a stop; other positions are answered at once.
    func search(_ search: EngineSearch) throws(EngineError) -> [EngineLine] {
        shared.withLock { [number] in $0.log.append("\(number) \(search.startFEN)") }
        // Like the C engine: a stop from before the search is lost.
        stopped.withLock { $0 = false }
        while search.startFEN == "slow", !(stopped.withLock { $0 } && shared.withLock { $0.reactsToStop }) {
            Thread.sleep(forTimeInterval: 0.002)
        }
        return [EngineLine(uci: "e2e4", score: .centipawns(0), depth: 1)]
    }
}

@Suite struct ChessEngineRulesTests {
    let shared = FakeCore.Shared(initialState: FakeCore.Script())
    let quick = EngineSearch(startFEN: "quick", nodes: 1)
    let slow = EngineSearch(startFEN: "slow", nodes: 1)

    func engine(_ change: (inout ChessEngine.Limits) -> Void = { _ in }) -> ChessEngine {
        var limits = ChessEngine.Limits()
        change(&limits)
        return ChessEngine(limits: limits) { [shared] in FakeCore(shared) }
    }

    func eventually(_ what: Comment, _ condition: () async -> Bool) async throws {
        for _ in 0..<2_000 {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record(what)
    }

    @Test func theRulesOfTheSpecification() {
        let limits = ChessEngine.Limits()
        #expect(limits.start == .seconds(8) && limits.search == .seconds(3))
        #expect(limits.answerAfterStop == .seconds(5) && limits.idle == .seconds(60) && ChalCore.hashMegabytes == 16)
    }

    @Test func oneEngineForAllSearches() async throws {
        let engine = engine()
        #expect(await !engine.hasWorker)
        for _ in 0..<3 { #expect(try await engine.search(quick).count == 1) }
        await engine.newGame()
        for _ in 0..<2 { _ = try await engine.search(quick) }
        #expect(shared.withLock(\.log) == ["1 quick", "1 quick", "1 quick", "1 new game", "1 quick", "1 quick"])
    }

    @Test func anEngineThatHangsIsReplaced() async throws {
        shared.withLock { $0.reactsToStop = false }
        let engine = engine {
            $0.search = .milliseconds(30)
            $0.answerAfterStop = .milliseconds(60)
        }
        await #expect(throws: EngineError.timedOut) { try await engine.search(slow) }
        #expect(await !engine.hasWorker && shared.withLock(\.alive) == 1, "the search still holds the old engine")
        #expect(try await engine.search(quick).count == 1)
        #expect(shared.withLock(\.log) == ["1 slow", "2 quick"])
        shared.withLock { $0.reactsToStop = true }
        try await eventually("the old engine is freed when its search returns") { shared.withLock(\.alive) == 1 }
    }

    @Test func theLimitEndsASearch() async throws {
        let engine = engine { $0.search = .milliseconds(30) }
        #expect(try await engine.search(slow).count == 1)
        #expect(try await engine.search(quick).count == 1 && shared.withLock(\.made) == 1)
    }

    /// The stop may come before the search has begun on its thread.
    @Test func cancellingIsNeverLost() async throws {
        let engine = engine()
        for _ in 0..<50 {
            let search = Task { try await engine.search(slow) }
            search.cancel()
            await #expect(throws: CancellationError.self) { try await search.value }
        }
        #expect(try await engine.search(quick).count == 1 && shared.withLock(\.made) == 1)
    }

    @Test func aWaitingSearchCanBeCancelled() async throws {
        let engine = engine()
        let first = Task { try await engine.search(slow) }
        try await eventually("the first search runs") { shared.withLock(\.log.count) == 1 }
        let second = Task { try await engine.search(quick) }
        second.cancel()
        engine.stop()
        #expect(try await first.value.count == 1)
        await #expect(throws: CancellationError.self) { try await second.value }
        #expect(shared.withLock(\.log) == ["1 slow"], "the second one never reached the engine")
    }

    @Test func anEngineThatDoesNotStart() async throws {
        let none = ChessEngine(limits: ChessEngine.Limits()) { nil }
        await #expect(throws: EngineError.unavailable) { try await none.search(quick) }

        let isStuck = OSAllocatedUnfairLock(initialState: true)
        var limits = ChessEngine.Limits()
        limits.start = .milliseconds(40)
        let late = ChessEngine(limits: limits) { [shared] in
            while isStuck.withLock({ $0 }) { Thread.sleep(forTimeInterval: 0.002) }
            return FakeCore(shared)
        }
        await #expect(throws: EngineError.unavailable) { try await late.search(quick) }
        isStuck.withLock { $0 = false }
        #expect(try await late.search(quick).count == 1, "retry")
        try await eventually("the late one is freed") { shared.withLock(\.alive) == 1 }
    }

    @Test func memoryIsGivenBackAfterTheLastUser() async throws {
        let engine = engine { $0.idle = .milliseconds(50) }
        var leases = [engine.lease(), engine.lease()]
        _ = try await engine.search(quick)
        try await Task.sleep(for: .milliseconds(150))
        #expect(await engine.hasWorker, "in use")
        leases.removeLast()
        try await Task.sleep(for: .milliseconds(150))
        #expect(await engine.hasWorker, "still one user")
        leases.removeAll()
        try await eventually("freed") { await !engine.hasWorker }

        // Without any lease a search keeps the engine for the same time.
        _ = try await engine.search(quick)
        try await eventually("freed") { await !engine.hasWorker }
        #expect(shared.withLock(\.made) == 2 && shared.withLock(\.alive) == 0)
    }
}
