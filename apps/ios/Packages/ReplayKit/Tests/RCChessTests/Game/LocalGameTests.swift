import Foundation
import RCTestSupport
import Testing

@testable import RCChess

let startTime = 1_700_000_000_000

func botSnapshot(
    _ human: Side = .white, clock: ClockSetting? = ClockSetting(initialSeconds: 600), rev: Int = 0, moves: String = "",
    clocks: [Milliseconds] = [], end: LocalGameEnd? = nil
) -> BotGameSnapshot {
    BotGameSnapshot(
        ref: "cbot1", human: human, botElo: 1400, clock: clock, rev: rev, moves: ChessRules.splitMoves(moves),
        clocksAfterMoves: clocks, end: end)
}

/// packages/game-core/test/local-runner.test.ts. Every end must also pass the server's check.
@Suite struct LocalGameTests {
    let t = startTime

    func start(_ snapshot: BotGameSnapshot = botSnapshot()) throws -> LocalGame {
        try #require(LocalGame(snapshot, at: startTime))
    }

    /// Plays for whoever is to move.
    func play(_ game: inout LocalGame, _ uci: String, at time: Milliseconds) throws {
        let result = game.play(uci, by: game.chess.turn, at: time)
        guard case .success(.move) = result else {
            Issue.record("\(uci): \(result)")
            throw LocalGame.Refusal.illegal
        }
    }

    @Test func theBotMovesFirstWhenTheMemberHasBlack() throws {
        var game = try start(botSnapshot(.black))
        #expect(game.isBotsTurn)
        let tooEarly = game.play("e7e5", by: .black, at: t + 10)
        #expect(tooEarly == .failure(.notYourTurn))
        try play(&game, "e2e4", at: t + 500)
        #expect(game.chess.turn == .black && !game.isBotsTurn)
    }

    @Test func clocksStartAfterTwoMoves() throws {
        var game = try start()
        try play(&game, "e2e4", at: t + 5_000)
        #expect(game.clocks.white == 600_000 && game.clocks.run == nil)
        try play(&game, "e7e5", at: t + 6_000)
        #expect(game.clocks.run == .white && game.clocks.at == t + 6_000)
        try play(&game, "g1f3", at: t + 16_000)
        #expect(game.clocks.white == 590_000 && game.clocksAfterMoves == [600_000, 600_000, 590_000] && game.rev == 3)
    }

    @Test func undoGivesTheClocksBack() throws {
        var game = try start()
        try play(&game, "e2e4", at: t + 1_000)
        try play(&game, "e7e5", at: t + 2_000)
        try play(&game, "g1f3", at: t + 12_000)
        try play(&game, "b8c6", at: t + 14_000)
        let rev = game.rev
        let two = game.undo(at: t + 20_000)
        #expect(two?.map(\.san) == ["Nf3", "Nc6"] && two.map(game.tookBack) == "Took back 2.Nf3 and 2…Nc6.")
        #expect(game.uciMoves == ["e2e4", "e7e5"] && game.clocksAfterMoves == [600_000, 600_000])
        #expect(game.clocks == Clocks(white: 600_000, black: 600_000, run: .white, at: t + 20_000))
        #expect(game.assists.undos == 1 && game.rev == rev + 1)

        try play(&game, "d2d4", at: t + 25_000)
        let one = game.undo(at: t + 26_000)
        #expect(one?.map(\.san) == ["d4"] && game.uciMoves == ["e2e4", "e7e5"])
        var fresh = try start()
        let none = fresh.undo(at: t)
        #expect(none == nil && fresh.rev == 0)
        var bot = try start(botSnapshot(.black))
        try play(&bot, "e2e4", at: t)
        let notMine = bot.undo(at: t)
        #expect(notMine == nil, "the bot's first move stays")
    }

    @Test func undoAfterResumingFromTheServer() throws {
        // The clocks before each move are rebuilt from what the movers had left.
        var game = try start(
            botSnapshot(rev: 4, moves: "e2e4 e7e5 g1f3 b8c6", clocks: [600_000, 600_000, 590_000, 580_000]))
        _ = game.undo(at: t)
        #expect(game.clocks == Clocks(white: 600_000, black: 600_000, run: .white, at: t))
    }

    func check(_ game: LocalGame) throws -> BotGameCompletion {
        let completion = try #require(game.completion)
        try BotGameCheck(startFEN: game.startFEN, human: game.human, clock: game.clock).check(completion)
        return completion
    }

    @Test func ends() throws {
        var mate = try start()
        for (index, uci) in ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"].enumerated() {
            try play(&mate, uci, at: t + index * 1_000)
        }
        let won = try check(mate)
        #expect(won.result == .white && won.method == .checkmate && mate.end?.ply == 7)
        let after = mate.play("e8f7", by: .black, at: t + 9_000)
        #expect(after == .failure(.ended))

        var resigned = try start()
        try play(&resigned, "e2e4", at: t)
        resigned.resign(at: t + 1)
        #expect(try check(resigned).result == .black)

        var aborted = try start()
        let first = aborted.abort(at: t)
        #expect(try first && check(aborted).result == .aborted && aborted.end?.abortedBy == .white)

        var two = try start()
        try play(&two, "e2e4", at: t)
        try play(&two, "e7e5", at: t + 1)
        let late = two.abort(at: t + 2)
        #expect(!late && !two.hasEnded)
        let offered = two.offerDraw()
        two.answerDraw(accepted: true, at: t + 3)
        #expect(try offered && check(two).method == .agreement && two.completion?.result == .draw)
    }

    @Test func aDrawOfferWaitsFourPlies() throws {
        var game = try start()
        let early = game.offerDraw()
        #expect(!early)
        try play(&game, "e2e4", at: t)
        try play(&game, "e7e5", at: t)
        let first = game.offerDraw()
        let second = game.offerDraw()
        #expect(first && !second && game.drawOfferPly == 2)
        game.answerDraw(accepted: false, at: t)
        let tooSoon = game.offerDraw()
        #expect(!tooSoon && game.nextDrawOfferPly == 6)
        for uci in ["g1f3", "b8c6", "f1c4", "g8f6"] { try play(&game, uci, at: t) }
        let again = game.offerDraw()
        #expect(again && game.drawOfferPly == 6)
        try play(&game, "d2d3", at: t)
        #expect(game.drawOfferPly == nil && game.nextDrawOfferPly == 10, "a move answers it")
    }

    @Test func theEndCarriesBothClocks() throws {
        var game = try start(botSnapshot(clock: ClockSetting(initialSeconds: 900)))
        try play(&game, "e2e4", at: t + 1_000)
        try play(&game, "e7e5", at: t + 2_000)
        game.resign(at: t + 29_000)
        #expect(
            game.completion?.finalClocksMs == .init(w: 873_000, b: 900_000)
                && game.completion?.endedAtClient == t + 29_000)
        var untimed = try start(botSnapshot(clock: nil))
        try play(&untimed, "e2e4", at: t)
        untimed.resign(at: t + 1)
        #expect(untimed.completion?.finalClocksMs == nil && untimed.completion?.clocksMs == [])
    }

    @Test func theFlagFallsAndAPauseStopsTheClock() throws {
        var game = try start(botSnapshot(clock: ClockSetting(initialSeconds: 60)))
        try play(&game, "e2e4", at: t)
        try play(&game, "e7e5", at: t + 1_000)
        game.pause(at: t + 2_000)
        let hidden = game.tick(at: t + 500_000)
        #expect(!hidden && game.nextDeadline == nil, "no flag while hidden")
        game.resume(at: t + 32_000)
        #expect(game.nextDeadline == t + 31_000 + 60_000)
        let early = game.tick(at: t + 31_000 + 59_000)
        #expect(!early)
        let due = game.tick(at: t + 31_000 + 60_001)
        #expect(due && game.end?.method == .timeout && game.end?.winner == .black)
        #expect(try check(game).finalClocksMs?.w == 0)
    }

    @Test func aMoveAfterTheFlagLoses() throws {
        var game = try start(botSnapshot(clock: ClockSetting(initialSeconds: 60)))
        try play(&game, "e2e4", at: t)
        try play(&game, "e7e5", at: t)
        let late = game.play("g1f3", by: .white, at: t + 60_000)
        #expect(late == .success(.tooLate) && game.end?.method == .timeout && game.moves.count == 2)
    }

    @Test func refusals() throws {
        var game = try start(
            BotGameSnapshot(ref: "x", startFEN: "7k/P7/8/8/8/8/8/K7 w - - 0 1", human: .white, clock: nil))
        let promotion = game.play("a7a8", by: .white, at: t)
        #expect(promotion == .failure(.promotionNeeded))
        for uci in ["a7b8q", "", "xx", "a7a8k"] {
            let refused = game.play(uci, by: .white, at: t)
            #expect(refused == .failure(.illegal), "\(uci)")
        }
        #expect(game.rev == 0 && LocalGame(botSnapshot(moves: "e2e5"), at: t) == nil)
    }

    @Test func studyTime() throws {
        var snapshot = botSnapshot()
        snapshot.study = 30_000
        var game = try start(snapshot)
        #expect(game.isStudying && game.nextDeadline == t + 30_000)
        let locked = game.play("e2e4", by: .white, at: t)
        let early = game.tick(at: t + 29_999)
        #expect(locked == .failure(.study) && !early)
        var ready = game
        ready.endStudy()
        let over = game.tick(at: t + 30_000)
        #expect(ready.phase == .playing && over && game.phase == .playing && game.nextDeadline == nil)
        snapshot.moves = ["e2e4"]
        #expect(try !start(snapshot).isStudying, "never after a move")
    }

    // MARK: Journal

    func roundTrip(_ journal: BotGameJournal) throws -> BotGameJournal {
        try JSONDecoder().decode(BotGameJournal.self, from: JSONEncoder().encode(journal))
    }

    @Test func timeSpentOnAMoveStaysSpentAfterARestart() throws {
        let snapshot = botSnapshot(clock: ClockSetting(initialSeconds: 180))
        var game = try start(snapshot)
        try play(&game, "e2e4", at: t + 1_000)
        try play(&game, "e7e5", at: t + 2_000)
        try play(&game, "g1f3", at: t + 5_000)
        try play(&game, "b8c6", at: t + 6_000)
        let left = game.clocks.white
        game.pause(at: t + 15_000)
        var journal = try roundTrip(game.journal(at: t + 15_000))
        #expect(journal.running == .init(side: .white, ply: 4, ms: left - 9_000))
        let resumed = try #require(LocalGame(snapshot, journal: journal, at: t + 35_000))
        #expect(resumed.clocks.run == .white && resumed.clocks.white == left - 9_000 && resumed.clocks.at == t + 35_000)
        journal.running = .init(side: .white, ply: 2, ms: 1_000)
        #expect(LocalGame(snapshot, journal: journal, at: t)?.clocks.white == left, "of another position")
        journal.running = nil
        #expect(LocalGame(snapshot, journal: journal, at: t)?.clocks.white == left)
    }

    @Test func journalFormAndWhichCopyIsNewer() throws {
        var game = try start()
        try play(&game, "e2e4", at: t + 1_000)
        try play(&game, "e7e5", at: t + 2_000)
        game.countHint(1)
        let journal = game.journal(at: t + 3_000)
        #expect(try roundTrip(journal) == journal && journal.rev == 3)
        #expect(journal.isNewer(than: 2) && journal.isNewer(than: 3) && !journal.isNewer(than: 4))
        var still = journal
        still.running = nil
        #expect(!still.isNewer(than: 3))

        var resigned = game
        resigned.resign(at: t + 4_000)
        let ended = try roundTrip(resigned.journal(at: t + 4_000))
        #expect(resigned.rev == game.rev && ended.running == nil && ended.isNewer(than: 3) && !ended.isNewer(than: 4))
        let shown = try #require(LocalGame(botSnapshot(), journal: ended, at: t + 90_000))
        #expect(shown.end == resigned.end && shown.completion == resigned.completion, "the same end is sent again")

        var resumed = try #require(LocalGame(botSnapshot(), journal: journal, at: t + 10_000))
        #expect(resumed.uciMoves == ["e2e4", "e7e5"] && resumed.rev == 3 && resumed.assists.hints == 1)
        try play(&resumed, "g1f3", at: t + 11_000)
        _ = resumed.undo(at: t + 12_000)
        #expect(resumed.rev == 5 && resumed.checkpoint.rev == 5)
    }

    @Test func malformedJournals() throws {
        func read(_ json: String) -> BotGameJournal? {
            try? JSONDecoder().decode(BotGameJournal.self, from: Data(json.utf8))
        }
        let rest = #""clocksMs":[],"startedAt":1,"assists":{"hints":0,"undos":0},"updatedAt":2"#
        #expect(read(#"{"v":1,"rev":0,"moves":["e2e4"],"# + rest + "}") != nil)
        #expect(read("{bad") == nil && read("[]") == nil)
        #expect(read(#"{"v":1,"rev":0,"moves":["e2e9"],"# + rest + "}") == nil)
        #expect(
            read(#"{"v":2,"rev":0,"moves":[],"# + rest + "}") == nil
                && read(#"{"v":1,"rev":-1,"moves":[],"# + rest + "}") == nil)
        let odd = read(#"{"v":1,"rev":0,"moves":[],"running":{"side":"x","ply":4,"ms":1},"# + rest + "}")
        #expect(odd != nil && odd?.running == nil, "a malformed running clock is ignored")
    }

    @Test func randomGamesAlwaysEndInATrueResult() throws {
        var dice = BotDice(seed: 20)
        var ends: [EndMethod: Int] = [:]
        for number in 0..<60 {
            let clock = number % 3 == 0 ? nil : ClockSetting(initialSeconds: 60, incrementSeconds: number % 2)
            let snapshot = botSnapshot(number % 2 == 0 ? .white : .black, clock: clock)
            var game = try start(snapshot)
            var now = t
            while !game.hasEnded {
                now += Int(dice.next() * 1_500)
                let move = dice.pick(game.chess.legalUCIMoves)
                _ = game.play(move.uci, by: game.chess.turn, at: now)
                if number % 5 == 0, game.moves.count == 90, !game.hasEnded { game.resign(at: now) }
                if dice.next() < 0.03 { _ = game.undo(at: now) }
                if dice.next() < 0.03 {
                    game = try #require(LocalGame(snapshot, journal: roundTrip(game.journal(at: now)), at: now))
                }
            }
            let completion = try #require(game.completion)
            do {
                try BotGameCheck(startFEN: game.startFEN, human: game.human, clock: clock, elapsed: now - t).check(
                    completion)
            } catch {
                Issue.record("game \(number): \(error)")
            }
            ends[completion.method, default: 0] += 1
        }
        #expect(ends.count >= 3, "\(ends)")
    }
}

/// packages/game-core/test/adjudicate.test.ts
@Suite struct BotGameCheckTests {
    typealias Problem = BotGameCheck.Problem

    func problem(
        _ moves: [String], _ result: BotGameCompletion.Result, _ method: EndMethod, from fen: String = FEN.initial,
        clocks: [Milliseconds] = [], clock: ClockSetting? = ClockSetting(initialSeconds: 600), human: Side = .white,
        elapsed: Milliseconds? = nil
    ) -> Problem? {
        do {
            try BotGameCheck(startFEN: fen, human: human, clock: clock, elapsed: elapsed).check(
                BotGameCompletion(
                    rev: 1, moves: moves, clocksMs: clocks, result: result, method: method, assists: BotAssists(),
                    endedAtClient: 0))
            return nil
        } catch {
            return error
        }
    }

    @Test func trueEndsOnTheBoard() throws {
        let cases: [(String, String, BotGameCompletion.Result, EndMethod)] = [
            (FEN.initial, "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#", .white, .checkmate),
            ("6k1/8/5K2/8/8/8/5Q2/8 w - - 0 57", "Kg6 Kh8 Qf7", .draw, .stalemate),
            (FEN.initial, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8", .draw, .threefold),
            ("8/8/4k3/8/8/4K3/8/R6r w - - 98 120", "Ra7 Rh2", .draw, .fiftyMove),
            ("8/8/4k3/8/8/2K5/8/2r5 b - - 0 69", "Rc2+ Kxc2", .draw, .insufficientMaterial),
        ]
        for (fen, sans, result, method) in cases {
            #expect(try problem(uciLine(fen, sans), result, method, from: fen) == nil, "\(method)")
        }
    }

    @Test func falseClaimsOnTheBoard() throws {
        let mate = try uciLine(FEN.initial, "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#")
        #expect(problem(Array(mate.prefix(4)), .white, .checkmate) == .boardMismatch)
        #expect(
            problem(mate, .black, .checkmate) == .wrongWinner && problem(mate, .black, .resignation) == .boardMismatch)
        let fen = "6k1/8/5K2/8/8/8/5Q2/8 w - - 0 57"
        let padded = try uciLine(fen, "Kg6 Kh8 Qf7") + ["h8g8"]
        #expect(problem(padded, .black, .resignation, from: fen) == .playedOn(ply: 3))
        #expect(problem(["e2e4", "e7e5", "e1e3"], .black, .resignation) == .illegalMove(ply: 3))
    }

    @Test func resignation() throws {
        let moves = try uciLine(FEN.initial, "e4 e5 Nf3")
        #expect(problem(moves, .black, .resignation) == nil && problem(moves, .white, .resignation) == .botResigned)
        #expect(problem(moves, .draw, .resignation) == .wrongWinner)
    }

    @Test func timeAndClocks() throws {
        let moves = try uciLine(FEN.initial, "e4 e5 Nf3 Nc6")
        let clocks = [600_000, 600_000, 590_000, 580_000]
        #expect(problem(moves, .black, .timeout, clocks: clocks) == nil)
        #expect(problem(moves, .white, .timeout, clocks: clocks) == .wrongWinner)
        #expect(
            problem(
                moves, .black, .timeout, clocks: [600_000, 600_000, 605_000, 580_000],
                clock: ClockSetting(initialSeconds: 600, incrementSeconds: 2)) == .clockIncrease(ply: 3))
        #expect(problem(moves, .black, .timeout, clocks: [600_000, 600_000, -1, 580_000]) == .clockRange(ply: 3))
        #expect(problem(moves, .black, .timeout, clocks: [600_000]) == .clockCount)
        #expect(problem(moves, .black, .timeout, clock: nil) == .timeoutWithoutClock)
        #expect(problem(moves, .black, .resignation, clocks: clocks, clock: nil) == .clockCount)
        let fen = "7R/8/4k3/8/8/2K5/8/7r b - - 0 79"
        let bare = try uciLine(fen, "Rh2 Rxh2 Kd5")
        #expect(problem(bare, .draw, .timeoutVsInsufficient, from: fen) == nil)
        #expect(problem(bare, .black, .timeout, from: fen) == .boardMismatch)
    }

    @Test func agreementAbortAndAbandoned() throws {
        let one = try uciLine(FEN.initial, "e4")
        let two = try uciLine(FEN.initial, "e4 e5")
        #expect(problem(two, .draw, .agreement) == nil && problem(one, .draw, .agreement) == .tooFewMoves)
        #expect(problem(one, .aborted, .aborted) == nil && problem(two, .aborted, .aborted) == .tooManyMoves)
        #expect(problem(two, .black, .abandoned) == .notPossible)
    }

    @Test func theBotsFlagMustFitTheTimeSinceTheStart() {
        let clock = ClockSetting(initialSeconds: 300)
        func bot(_ elapsed: Milliseconds?) -> Problem? {
            problem(
                ["e2e4", "e7e5"], .black, .timeout, clocks: [300_000, 300_000], clock: clock, human: .black,
                elapsed: elapsed)
        }
        #expect(bot(nil) == .timeLeft && bot(20_000) == .timeLeft && bot(300_500) == nil)
        #expect(problem(["e2e4"], .white, .timeout, clocks: [300_000], clock: clock, human: .black) == nil)
    }
}
