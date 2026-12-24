import Testing

@testable import RCChess

let operaGame = """
    e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 \
    Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#
    """

/// packages/game-core/test/pgn.test.ts
@Suite struct PGNTests {
    func pgn(
        _ moves: [String], _ event: PGN.Event = .friend, from fen: String = FEN.initial, clocks: [Milliseconds] = [],
        clock: ClockSetting? = ClockSetting(initialSeconds: 300, incrementSeconds: 3), method: EndMethod? = nil,
        winner: Side? = nil
    ) -> PGN {
        PGN(
            ref: "cm3k8r2p0000qwerty1234567", event: event, date: 1_795_197_600_000, white: "knightowl_88",
            black: "martin_k", startFEN: fen, moves: moves, clocks: clocks, clock: clock, method: method, winner: winner
        )
    }

    func flat(_ text: String) -> String { text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    @Test func aWholeGame() throws {
        let moves = try uciLine(FEN.initial, operaGame)
        let text = try pgn(
            moves, clocks: moves.indices.map { 300_000 - $0 * 1_234 }, method: .checkmate, winner: .white
        ).text()
        let read = SimplePGN(text)
        #expect(read.sans == ChessRules.splitMoves(operaGame))
        #expect(
            read.tags == [
                "Event": "Replay Chess · Friend game", "Site": "https://playchess.tech/game/cm3k8r2p0000qwerty1234567",
                "Date": "2026.11.20", "White": "knightowl_88", "Black": "martin_k", "Result": "1-0",
                "TimeControl": "300+3",
                "Termination": "Normal",
            ])
        #expect(flat(text).contains("1. e4 {[%clk 0:05:00.0]} 1... e5 {[%clk 0:04:58.7]}"))
        #expect(text.hasSuffix(" 1-0\n") && !text.contains(".\n"), "a number stays with its move")
        #expect(text.split(separator: "\n").allSatisfy { $0.count <= 80 || $0.hasPrefix("[") })
    }

    @Test func clockTexts() {
        #expect(
            [298_300, 298_399, 3_725_400, 0, -5].map(PGN.clockText) == [
                "0:04:58.3", "0:04:58.3", "1:02:05.4", "0:00:00.0", "0:00:00.0",
            ])
    }

    @Test func aGameFromAPositionWithBlackToMove() throws {
        let fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 3 10"
        let moves = try uciLine(fen, "Nf6 Nc3 Bc5")
        let text = try pgn(moves, from: fen, method: .resignation, winner: .black).text()
        #expect(text.contains("[SetUp \"1\"]\n[FEN \"\(fen)\"]"))
        #expect(text.hasSuffix("\n10... Nf6 11. Nc3 Bc5 0-1\n"))
        let clocks = try pgn(moves, from: fen, clocks: [290_000, 280_000, 270_000]).text()
        #expect(
            flat(clocks).hasSuffix(
                "10... Nf6 {[%clk 0:04:50.0]} 11. Nc3 {[%clk 0:04:40.0]} 11... Bc5 {[%clk 0:04:30.0]} *"))
    }

    @Test func tags() throws {
        let terminations = EndMethod.allCases.map { pgn([], method: $0).termination }
        #expect(Set(terminations) == ["Normal", "Time forfeit", "Abandoned"] && pgn([]).termination == nil)
        #expect(pgn([], method: .timeoutVsInsufficient).termination == "Time forfeit")
        #expect(pgn([], method: .aborted).result == "*" && pgn([], method: .aborted).termination == "Abandoned")

        var drawn = pgn(try uciLine(FEN.initial, "e4 e5 Nf3 d6"), method: .agreement)
        (drawn.eco, drawn.opening, drawn.whiteElo) = ("C41", "Philidor Defense", 1184)
        drawn.white = #"a "b" \c"#
        let text = try drawn.text()
        #expect(text.contains("[Result \"1/2-1/2\"]") && !text.contains("BlackElo"))
        #expect(text.contains("[ECO \"C41\"]\n[Opening \"Philidor Defense\"]\n[WhiteElo \"1184\"]"))
        #expect(text.contains(#"[White "a \"b\" \\c"]"#))

        let bot = try pgn(uciLine(FEN.initial, "e4 e5"), .bot, clock: nil).text()
        #expect(bot.contains("[TimeControl \"-\"]") && bot.contains("[Event \"Replay Chess · Bot game\"]"))
        #expect(throws: ChessRules.ReplayError.self) { try pgn(["e2e5"]).text() }
    }
}
