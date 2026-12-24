import RCTestSupport
import Testing

@testable import RCChess

/// packages/game-core/test/strength.test.ts and the vectors `prng`, `botPicks`, `allowsMateInOne`
@Suite struct BotEngineTests {
    /// The weak rungs of the web, which the vectors were made with.
    static let webRungs: [Int: BotRung] = [
        400: .init(
            elo: 400, nodes: 100, lines: 4, weakening: .init(alternativeShare: 0.6, maximumLoss: 300, randomShare: 0.41)
        ),
        600: .init(
            elo: 600, nodes: 250, lines: 4, weakening: .init(alternativeShare: 0.6, maximumLoss: 250, randomShare: 0.31)
        ),
        800: .init(
            elo: 800, nodes: 500, lines: 4, weakening: .init(alternativeShare: 0.6, maximumLoss: 200, randomShare: 0.21)
        ),
        1000: .init(
            elo: 1000, nodes: 750, lines: 3, weakening: .init(alternativeShare: 0.6, maximumLoss: 150, randomShare: 0.2)
        ),
        1200: .init(
            elo: 1200, nodes: 1050, lines: 3,
            weakening: .init(alternativeShare: 0.6, maximumLoss: 120, randomShare: 0.14)),
    ]
    static let strong = BotRung(elo: 2000, nodes: 120_000, lines: 1, weakening: nil)

    struct Line: Decodable {
        var uci: String
        var cp: Int?
        var mate: Int?
        var line: EngineLine {
            EngineLine(uci: uci, score: mate.map(EngineScore.mate) ?? .centipawns(cp ?? 0), depth: 1)
        }
    }

    // MARK: Dice

    struct DiceCase: Decodable {
        var ref: String
        var ply: Int
        var hash: UInt32
        var seed: UInt32
        var first: [Double]
    }

    @Test func diceVectors() throws {
        let cases: [DiceCase] = try Fixture.vector("prng")
        #expect(cases.count == 5)
        for item in cases {
            #expect(BotDice.hash(item.ref) == item.hash)
            var dice = BotDice(ref: item.ref, ply: item.ply)
            var seeded = BotDice(seed: item.seed)
            for expected in item.first {
                let (one, two) = (dice.next(), seeded.next())
                #expect(one == expected && two == expected)
            }
        }
    }

    // MARK: Move choice

    struct PickCase: Decodable {
        var ref: String
        var elo: Int
        var fen: String
        var lines: [Line]
        var picksForPly0to19: [String]
    }

    @Test func pickVectors() throws {
        let cases: [PickCase] = try Fixture.vector("botPicks")
        #expect(cases.count == 11)
        for item in cases {
            let rung = try #require(Self.webRungs[item.elo])
            let position = try Chess(fen: item.fen)
            let picks = (0..<20).map {
                BotEngine.choose(ref: item.ref, ply: $0, position: position, rung: rung, lines: item.lines.map(\.line))
            }
            #expect(picks == item.picksForPly0to19, "\(item.ref) \(item.elo)")
        }
    }

    struct MateCase: Decodable {
        var fen: String
        var uci: String
        var allowsMateInOne: Bool
    }

    @Test func mateInOneVectors() throws {
        let cases: [MateCase] = try Fixture.vector("allowsMateInOne")
        #expect(cases.count == 3)
        for item in cases {
            #expect(
                BotEngine.allowsMateInOne(try Chess(fen: item.fen), item.uci) == item.allowsMateInOne, "\(item.uci)")
        }
        #expect(BotEngine.allowsMateInOne(Chess(), "e2e5"), "a move that is not legal is never chosen")
    }

    @Test func weakChoicesAreSeededAndNeverAllowMateInOne() throws {
        let lines = [("e2e4", 30), ("d2d4", 25), ("g1f3", 20), ("f2f3", -400)].map {
            EngineLine(uci: $0, score: .centipawns($1), depth: 1)
        }
        let weakest = try #require(Self.webRungs[400])
        func pick(_ ref: String, _ ply: Int, _ rung: BotRung) -> String? {
            BotEngine.choose(ref: ref, ply: ply, position: Chess(), rung: rung, lines: lines)
        }
        #expect(pick("cref", 0, weakest) == pick("cref", 0, weakest))
        #expect(pick("cref", 0, Self.strong) == "e2e4")
        let picks = Set((0..<200).compactMap { pick("x", $0, weakest) })
        #expect(picks.contains("e2e4") && picks.count > 1)
        #expect(!picks.contains("f2f3"), "a line losing 430 cp is no alternative at 400")

        let danger = try Chess(fen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2")
        #expect(BotEngine.allowsMateInOne(danger, "g2g4"))
        let only = [EngineLine(uci: "e2e4", score: .centipawns(0), depth: 1)]
        for ply in 0..<300 {
            #expect(BotEngine.choose(ref: "y", ply: ply, position: danger, rung: weakest, lines: only) != "g2g4")
        }
    }

    @Test func mateIsAlwaysPlayedAndNoLineMeansTheFirstLegalMove() throws {
        let weakest = try #require(Self.webRungs[400])
        let mate = [
            EngineLine(uci: "e2e4", score: .mate(3), depth: 5),
            EngineLine(uci: "d2d4", score: .centipawns(9), depth: 5),
        ]
        for ply in 0..<50 {
            #expect(BotEngine.choose(ref: "m", ply: ply, position: Chess(), rung: weakest, lines: mate) == "e2e4")
        }
        #expect(BotEngine.choose(ref: "m", ply: 0, position: Chess(), rung: weakest, lines: []) == "a2a3")
        let mated = try game(FEN.initial, "f3 e5 g4 Qh4#")
        #expect(BotEngine.choose(ref: "m", ply: 0, position: mated, rung: weakest, lines: []) == nil)
        #expect(EngineScore.mate(3).comparable == 99_997 && EngineScore.mate(-2).comparable == -99_998)
    }

    // MARK: Ladder

    struct LadderRow: Decodable {
        struct Weaken: Decodable {
            var altPct: Double
            var maxLossCp: Int
            var randomPct: Double
        }
        var elo: Int
        var nodes: UInt64
        var multiPv: Int
        var weaken: Weaken?
    }

    @Test func theLadderIsTheMeasuredFile() throws {
        let path = "packages/native-engine/ladder/ladder-native.json"
        let engine: String = try Fixture.part(of: path, "engine")
        let rows: [LadderRow] = try Fixture.part(of: path, "rows")
        #expect(BotLadder.engineVersion == engine)
        #expect(
            BotLadder.rungs
                == rows.map { row in
                    BotRung(
                        elo: row.elo, nodes: row.nodes, lines: row.multiPv,
                        weakening: row.weaken.map {
                            .init(alternativeShare: $0.altPct, maximumLoss: $0.maxLossCp, randomShare: $0.randomPct)
                        })
                })
    }

    @Test func nearestRungAndDefaultStrength() {
        #expect(BotLadder.rungs.map(\.elo) == [400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200])
        #expect(BotLadder.rung(for: 1300).elo == 1200, "a tie goes down")
        #expect(BotLadder.rung(for: 1310).elo == 1400 && BotLadder.rung(for: nil).elo == 1200)
        #expect(BotLadder.rung(for: 9000).elo == 2200 && BotLadder.rung(for: 0).elo == 400)
        for (rating, elo) in [(1184, 1200), (1150, 1200), (1149, 1100), (150, 400), (2900, 2200)] {
            #expect(BotLadder.defaultElo(rating: rating) == elo)
        }
        #expect(BotLadder.defaultElo(rating: nil) == 1200)
    }

    // MARK: Hints, draws, think time

    @Test func hintTexts() throws {
        #expect(BotHint(level: 1, position: Chess(), best: "g1f3")?.text == "Hint 1 of 2: look at your knight.")
        #expect(BotHint(level: 1, position: Chess(), best: "g1f3")?.arrow == nil)
        #expect(BotHint(level: 1, position: Chess(), best: "e2e4")?.text == "Hint 1 of 2: look at your pawn on e2.")
        let two = try #require(BotHint(level: 2, position: Chess(), best: "g1f3"))
        #expect(two.text == "Hint 2 of 2: play Nf3." && two.arrow == UCIMove("g1f3"))
        #expect(BotHint(level: 2, position: Chess(), best: "g1g3") == nil)
        let castle = try Chess(fen: "r3kbnr/pppqpppp/2n5/3p1b2/3P1B2/2N5/PPPQPPPP/R3KBNR w KQkq - 6 5")
        #expect(BotHint(level: 2, position: castle, best: "e1c1")?.text == "Hint 2 of 2: castle long, O-O-O.")
    }

    @Test func hintLevelsStartAgainInANewPosition() {
        var progress: BotHint.Progress?
        #expect(BotHint.Progress.next(progress, fen: FEN.initial) == 1)
        progress = .advanced(progress, fen: FEN.initial, to: 1)
        #expect(BotHint.Progress.next(progress, fen: FEN.initial) == 2)
        progress = .advanced(progress, fen: FEN.initial, to: 2)
        #expect(BotHint.Progress.next(progress, fen: FEN.initial) == nil)
        #expect(BotHint.Progress.next(progress, fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1") == 1)
    }

    @Test func drawPolicyAndThinkTime() {
        #expect(BotManners.acceptsDraw(plies: 60, evaluation: 29))
        #expect(!BotManners.acceptsDraw(plies: 59, evaluation: 0))
        #expect(
            !BotManners.acceptsDraw(plies: 80, evaluation: -30) && !BotManners.acceptsDraw(plies: 80, evaluation: nil))
        #expect(!BotManners.canOfferDraw(plies: 1) && BotManners.canOfferDraw(plies: 2))
        #expect(BotManners.drawAnswerDelay(random: 0) == 1500 && BotManners.drawAnswerDelay(random: 0.999) == 2499)
        let expected: [(Double, Int, Int?, Int)] = [
            (0, 20, 600_000, 450), (1, 40, 600_000, 1000), (1, 40, 20_000, 400), (0.5, 40, 5_000, 100),
            (0.5, 40, nil, 650),
        ]
        for (random, moves, remaining, delay) in expected {
            #expect(BotManners.thinkDelay(random: random, legalMoves: moves, remaining: remaining) == delay)
        }
    }
}

/// The searches the bot asks for.
@Suite struct BotSearchTests {
    /// Answers with fixed lines and remembers the searches.
    actor ScriptedEngine: EngineProtocol {
        private(set) var searches: [EngineSearch] = []
        private let lines: [EngineLine]
        init(_ lines: [EngineLine]) { self.lines = lines }
        func newGame() {}
        func search(_ search: EngineSearch) -> [EngineLine] {
            searches.append(search)
            return lines
        }
        nonisolated func stop() {}
    }

    @Test func everySearchCarriesTheWholeGameAndItsOwnLimits() async throws {
        let engine = ScriptedEngine([EngineLine(uci: "g1f3", score: .mate(2), depth: 4)])
        let bot = BotEngine(engine)
        let moves = ["e2e4", "e7e5"]
        #expect(try await bot.reply(ref: "r", startFEN: FEN.initial, moves: moves, elo: 1400) == "g1f3")
        #expect(try await bot.bestMove(startFEN: FEN.initial, moves: moves) == "g1f3")
        #expect(try await bot.evaluation(startFEN: FEN.initial, moves: moves) == 99_998)
        #expect(
            await engine.searches == [
                EngineSearch(startFEN: FEN.initial, moves: moves, nodes: 1100, moveTime: .seconds(3), multiPV: 4),
                EngineSearch(startFEN: FEN.initial, moves: moves, moveTime: .milliseconds(300)),
                EngineSearch(startFEN: FEN.initial, moves: moves, nodes: 20_000),
            ])
    }

    @Test func aBrokenGameIsAnError() async {
        let bot = BotEngine(ScriptedEngine([]))
        await #expect(throws: EngineError.illegalMoves) {
            try await bot.reply(ref: "r", startFEN: FEN.initial, moves: ["e2e5"], elo: 400)
        }
    }
}
