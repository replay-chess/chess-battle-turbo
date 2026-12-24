import Foundation
import Testing

@testable import RCChess

/// packages/chess-analysis/src/coach/hint.test.ts and src/see.test.ts
@Suite struct HintTextTests {
    let position = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19"

    func hint(_ fen: String, _ best: String, _ level: Int = 2) throws -> String? {
        HintText.text(level: level, position: try Chess(fen: fen), best: best)
    }

    @Test func everyReason() throws {
        let cases = [
            (position, "f1f5", "Rxf5 wins the loose bishop on f5."),
            ("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "d1d8", "Rd8# is mate."),
            ("r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7", "Nc7+ forks the king and the rook."),
            ("4k3/8/2p5/3n4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5 wins material."),
            ("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", "a1a8", "Ra8+ gives check."),
            ("4k3/4n3/8/8/8/8/8/R5K1 w - - 0 1", "a1e1", "Re1 pins the knight on e7."),
            ("8/P5k1/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q promotes to a queen."),
            (FEN.initial, "e2e4", "e4 is the engine’s move here."),
            (FEN.initial, "g1f3", "Nf3 is the engine’s move here."),
        ]
        for (fen, best, text) in cases { #expect(try hint(fen, best) == text) }
        #expect(try hint(position, "f1f5", 1) == "Look at your rook on f1.")
        #expect(try hint(position, "f1f7") == nil && hint(position, "d8d1", 1) == nil && hint(position, "") == nil)
    }

    @Test func exchanges() throws {
        func see(_ fen: String, _ square: String) throws -> Int {
            var chess = try Chess(fen: fen)
            let value = chess.bestExchange(on: sq(square))
            #expect(chess.fen == fen)
            return value
        }
        #expect(try see("4k3/8/8/3n4/8/8/8/3QK3 w - - 0 1", "d5") == 3, "a loose piece")
        #expect(try see("4k3/8/4p3/3n4/8/8/8/3QK3 w - - 0 1", "d5") == 0, "not with the queen")
        #expect(try see("4k3/8/4p3/3n4/4P3/8/8/3QK3 w - - 0 1", "d5") == 3, "the pawn first")
        #expect(try see("3rk3/8/8/3n4/8/8/3R4/3RK3 w - - 0 1", "d5") == 3, "a rook behind a rook")
        #expect(try see("3rk3/8/8/3n4/8/8/3R4/4K3 w - - 0 1", "d5") == 0)
        #expect(try see("4k3/8/4p3/3n4/8/8/8/3QR1K1 w - - 0 1", "d5") == 3, "a pinned guard cannot take back")
        #expect(try see(FEN.initial, "e5") == 0)
        #expect(Chess().exchangeGain(UCIMove("e2e5")!) == nil)
    }

    /// The exchange uses only the pieces that attack the square. It must equal the search over every legal move.
    @Test func exchangesOfRandomPositions() {
        func reference(_ chess: inout Chess, _ square: Square) -> Int {
            var best: Move?
            for move in chess.legalMoves where move.to == square && move.isCapture && !move.isEnPassant {
                if let promotion = move.promotion, promotion != .queen { continue }
                if best.map({ move.piece.value < $0.piece.value }) ?? true { best = move }
            }
            guard let best, let captured = best.captured else { return 0 }
            _ = chess.play(best.squares)
            let reply = reference(&chess, square)
            _ = chess.undo()
            return max(0, captured.value + (best.promotion == nil ? 0 : 8) - reply)
        }
        var dice = BotDice(seed: 9)
        var (chess, captures) = (Chess(), 0)
        for _ in 0..<1_500 {
            if chess.isGameOver { chess = Chess() }
            for square in Set(chess.legalMoves.filter(\.isCapture).map(\.to)) {
                captures += 1
                let expected = reference(&chess, square)
                let value = chess.bestExchange(on: square)
                #expect(value == expected, "\(chess.fen) \(square)")
            }
            _ = chess.play(dice.pick(chess.legalUCIMoves))
        }
        #expect(captures > 1_000)
    }
}

/// apps/web/features/practice/{runner,session}.test.ts
@Suite struct PracticeGameTests {
    func game(_ human: Side = .white, _ moves: String = "", from fen: String = FEN.initial) throws -> PracticeGame {
        var game = try #require(PracticeGame(startFEN: fen, human: human))
        for uci in ChessRules.splitMoves(moves) {
            let played = game.play(try #require(UCIMove(uci)))
            #expect(played != nil, "\(uci)")
        }
        return game
    }

    func uci(_ game: PracticeGame) -> String { game.moves.map(\.uci).joined(separator: " ") }

    @Test func positions() throws {
        var game = try game(.white, "e2e4 e7e5 d1h5")
        let illegal = game.play(try #require(UCIMove("e4e5")))
        #expect(illegal == nil && game.moves.count == 3)
        let live = game.position(after: 3)
        #expect(live.lastMove == .init(from: sq("d1"), to: sq("h5")) && live.label == "2.Qh5" && live.turn == .black)
        #expect(live.fen == game.chess.fen && game.position(after: 99) == live)
        #expect(game.position(after: 1).lastMove == .init(from: sq("e2"), to: sq("e4")))
        #expect(game.position(after: 0) == .init(fen: FEN.initial, turn: .white))
        #expect(game.labels == ["1.e4", "1…e5", "2.Qh5"])
        #expect(
            try self.game(.white, "b5a4 a8b8", from: "r3kb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/R3K2R w KQkq - 1 12")
                .labels
                == ["12.Ba4", "12…Rb8"])
        #expect(PracticeGame(startFEN: "8/8/8/8 w", human: .white) == nil)
    }

    @Test func takingBack() throws {
        var game = try game(.white, "e2e4 e7e5 g1f3 b8c6")
        game.takeBack()
        #expect(uci(game) == "e2e4 e7e5" && game.chess.turn == .white)
        _ = game.play(try #require(UCIMove("f1c4")))
        game.takeBack()
        #expect(uci(game) == "e2e4 e7e5", "one move while the engine thinks")
        game.takeBack()
        #expect(game.moves.isEmpty && !game.canTakeBack)

        var black = try self.game(.black, "e2e4 c7c5")
        black.takeBack()
        #expect(uci(black) == "e2e4" && !black.canTakeBack, "the engine's first move stays")
        black.takeBack()
        #expect(uci(black) == "e2e4")
        var reply = try self.game(.black, "e2e4 c7c5 g1f3")
        reply.takeBack()
        #expect(uci(reply) == "e2e4")
    }

    @Test func ends() throws {
        let mate = "f2f3 e7e5 g2g4 d8h4"
        #expect(
            try game(.black, mate).endText == "Checkmate · you won"
                && game(.white, mate).endText == "Checkmate · the engine won")
        let again = "g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8"
        #expect(try game(.white, again).endText == "Threefold repetition · draw")
        #expect(try game().end == nil && !game(.black, mate).isEnginesTurn)
        let stalemate = try game(.white, "f6g6 g8h8 f2f7", from: "6k1/8/5K2/8/8/8/5Q2/8 w - - 0 57")
        #expect(stalemate.endText == "Stalemate · draw")
    }

    @Test func saving() throws {
        let played = try game(.white, "e2e4 e7e5")
        let data = try JSONEncoder().encode(try #require(played.saved))
        let saved = try JSONDecoder().decode(PracticeGame.Saved.self, from: data)
        var fresh = try game()
        let restored = fresh.restore(saved)
        #expect(try restored && uci(fresh) == "e2e4 e7e5" && game().saved == nil)
        for bad in [
            PracticeGame.Saved(startFen: FEN.initial, moves: ["e2e4", "e2e4"]),
            .init(startFen: "8/8/8/8/8/8/8/k6K w - - 0 1", moves: []),
            .init(startFen: FEN.initial, moves: Array(repeating: "e2e4", count: 401)),
        ] {
            var other = try game()
            let restored = other.restore(bad)
            #expect(!restored && other.moves.isEmpty)
        }
    }
}

/// The controller of `PracticeScreen.tsx` and its hint (`hint.test.ts`, `copy.test.ts`).
@MainActor
@Suite struct PracticeSessionTests {
    let time = ManualTime(0)

    func session(
        _ human: Side = .white, _ engine: FakeEngine = FakeEngine(), from fen: String = FEN.initial,
        coachWords: PracticeSession.CoachWords? = nil
    ) async throws -> PracticeSession {
        let game = try #require(PracticeGame(startFEN: fen, human: human))
        let session = PracticeSession(
            game, source: .position, elo: 2200, engine: engine, time: time.time, random: { 0 }, coachWords: coachWords)
        #expect(session.status == "Starting the engine" && session.engineStatus == "Loading" && !session.acceptsMoves)
        #expect(session.memberStatus == "Waiting for the engine")
        session.start()
        await eventually { session.isEngineReady }
        return session
    }

    func reply(_ session: PracticeSession) async {
        let count = session.game.moves.count
        await eventually("the engine answers") { time.pending == [450] }
        time.advance(450)
        await eventually { session.game.moves.count > count }
    }

    @Test func aGame() async throws {
        let session = try await session(.white, FakeEngine(replies: ["e7e5", "b8c6"]))
        var heard: [String] = []
        session.onMove = { heard.append($0.san) }
        #expect(session.intro == "Engine 2200 plays Black. Untimed and unrated; take back as often as you like.")
        #expect(
            session.status == "Engine ready · your move as White" && session.memberStatus == "Your move"
                && session.acceptsMoves)
        #expect(session.boardLabel == "Practice board. Start position. White to move. Your move.")
        session.play(try #require(UCIMove("e2e4")))
        #expect(session.isThinking && session.status == "Engine thinking…" && session.engineStatus == "Thinking")
        #expect(session.memberStatus == "Engine to move" && !session.acceptsMoves)
        await reply(session)
        #expect(session.game.labels == ["1.e4", "1…e5"] && heard == ["e4", "e5"] && session.engineStatus == "Ready")
        #expect(session.boardLabel == "Practice board. Position after 1…e5. White to move. Your move.")

        session.play(try #require(UCIMove("g1f3")))
        session.takeBack()
        #expect(session.game.labels == ["1.e4", "1…e5"] && !session.isThinking)
        await eventually("the search is cancelled") { time.pending.isEmpty }
        session.reset()
        #expect(session.game.moves.isEmpty && !session.canReset)
        session.stop()
    }

    @Test func theEngineBegins() async throws {
        let session = try await session(.black, FakeEngine(replies: ["d2d4"]))
        #expect(session.intro == "Engine 2200 plays White. The engine moves first.")
        await reply(session)
        #expect(session.game.labels == ["1.d4"] && !session.game.canTakeBack && session.acceptsMoves)
        session.reset()
        #expect(session.isThinking, "it moves first again")
        session.stop()
        #expect(!session.isThinking)
    }

    @Test func lookingBackPausesTheEngine() async throws {
        let session = try await session(.white, FakeEngine(replies: ["e7e5", "e7e5"]))
        session.play(try #require(UCIMove("e2e4")))
        session.view(after: 0)
        #expect(session.position.fen == FEN.initial && session.memberStatus == "Viewing" && !session.isThinking)
        #expect(session.status == "Viewing an earlier move. Play from the live position." && !session.acceptsMoves)
        session.view(after: 1)
        #expect(session.viewed == nil && session.isThinking)
        await reply(session)
        #expect(session.game.moves.count == 2)
        session.stop()
    }

    @Test func aFailure() async throws {
        let engine = FakeEngine(fails: true)
        let session = try await session(.black, engine)
        await eventually { session.engineFailed }
        #expect(session.status == "Engine didn’t start." && session.engineStatus == "Not started")
        engine.state.withLock { $0.fails = false }
        session.retry()
        await reply(session)
        #expect(session.game.moves.count == 1)
        #expect(engine.state.withLock(\.leases) == 1)
        session.stop()
        #expect(engine.state.withLock(\.leases) == 0)
    }

    @Test func plainHints() async throws {
        let engine = FakeEngine(best: "g1f3")
        let session = try await session(.white, engine)
        session.showHint()
        await eventually { session.hint != nil }
        #expect(
            session.hint?.text == "Hint: look at your knight on g1." && session.hint?.arrow == nil && session.canHint)
        session.showHint()
        #expect(session.hint?.text == "Hint: look at your knight on g1. The arrow shows where it goes.")
        #expect(session.hint?.arrow == UCIMove("g1f3") && !session.canHint)
        session.showHint()
        #expect(engine.state.withLock(\.hintSearches) == 1)
        session.play(try #require(UCIMove("e2e4")))
        #expect(session.hint == nil)
        #expect(
            PracticeHint(level: 1, position: Chess(), best: "e7e5") == nil
                && PracticeHint(level: 1, position: Chess(), best: "x") == nil)
        session.stop()
    }

    @Test func theCoachsWords() async throws {
        let asked = Mutex<[String]>([])
        let answer = Mutex<String?>(nil)
        let session = try await session(.white, FakeEngine(best: "g1f3")) { _, level, best in
            asked.withLock { $0.append("\(level) \(best)") }
            return answer.withLock { $0 }
        }
        session.showHint()
        await eventually { asked.withLock(\.count) == 1 }
        #expect(session.hint?.text == "Look at your knight on g1.", "the template, when the server has nothing")
        answer.withLock { $0 = "Served." }
        session.showHint()
        #expect(session.hint?.text == "Nf3 is the engine’s move here." && session.hint?.arrow == UCIMove("g1f3"))
        await eventually { session.hint?.text == "Served." }
        #expect(asked.withLock { $0 } == ["1 g1f3", "2 g1f3"])

        // Back at the same position: the words that were served are kept.
        session.play(try #require(UCIMove("e2e4")))
        session.takeBack()
        session.showHint()
        await eventually { session.hint?.text == "Served." }
        session.showHint()
        #expect(session.hint?.text == "Served." && session.hint?.level == 2)
        #expect(asked.withLock { $0 } == ["1 g1f3", "2 g1f3", "1 g1f3"])
        session.stop()
    }
}
