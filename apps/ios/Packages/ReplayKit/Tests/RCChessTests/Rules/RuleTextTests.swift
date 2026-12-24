import RCTestSupport
import Testing

@testable import RCChess

/// packages/game-core/test/explainIllegal.test.ts
@Suite struct IllegalMoveTests {
    struct Case: Decodable {
        var id: String
        var fen: String
        var mover: Side?
        var from: Square
        var to: Square
        var reason: String
        var text: String
    }

    static func cases() throws -> [Case] {
        try Fixture.part(of: "packages/chess-fixtures/rules/illegal-reasons.json", "cases")
    }

    @Test func everyCaseOfTheFixture() throws {
        for item in try Self.cases() {
            let found = IllegalMove.explain(try Chess(fen: item.fen), from: item.from, to: item.to, mover: item.mover)
            // The web's `explainIllegal` never answers "legal"; it says the piece went back.
            #expect(found?.reason.rawValue ?? "fallback" == item.reason, "\(item.id)")
            #expect(found?.text ?? "the piece went back." == item.text, "\(item.id)")
            if let found { #expect(found.toast == "That move isn’t legal: \(item.text)") }
        }
    }

    @Test func theFixtureCoversEveryReason() throws {
        #expect(Set(try Self.cases().map(\.reason)) == Set(IllegalMove.Reason.allCases.map(\.rawValue)))
    }

    @Test func legalMovesGetNoReason() throws {
        #expect(IllegalMove.explain(Chess(), from: sq("e2"), to: sq("e4")) == nil)
        let enPassant = try Chess(fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2")
        #expect(IllegalMove.explain(enPassant, from: sq("e5"), to: sq("d6")) == nil)
    }

    @Test func namesOfThePlayers() {
        let names = (white: "knightowl_88", black: "martin_k")
        let found = IllegalMove.explain(Chess(), from: sq("e7"), to: sq("e5"), names: names)
        #expect(found?.text == "that’s martin_k’s piece.")
    }
}

/// packages/game-core/test/timeClass.test.ts
@Suite struct TimeControlTests {
    func clock(_ initial: Int, _ increment: Int = 0) -> ClockSetting? {
        ClockSetting(initialSeconds: initial, incrementSeconds: increment)
    }

    @Test func presetsMapToTheirPools() {
        #expect(
            ClockSetting.presets.map { Optional($0).timeLabel } == [
                "Bullet 1+0", "Bullet 2+1", "Blitz 3+0", "Blitz 3+2", "Blitz 5+0", "Blitz 5+3", "Rapid 10+0",
                "Rapid 15+10",
                "Rapid 30+0",
            ])
        #expect(
            ClockSetting.presets.map(\.label) == ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"])
        #expect(
            ClockSetting.presets.map(\.speed.pool)
                == [.bullet, .bullet, .blitz, .blitz, .blitz, .blitz, .rapid, .rapid, .rapid])
        #expect(ClockSetting(initialSeconds: 1800).speed == .classical)
        #expect(GameSpeed.classical.pool == .rapid && GameSpeed.untimed.pool == nil)
    }

    @Test func bandEdges() {
        let expected: [(ClockSetting?, GameSpeed)] = [
            (clock(179), .bullet), (clock(180), .blitz), (clock(479), .blitz), (clock(480), .rapid),
            (clock(1499), .rapid), (clock(1500), .classical), (clock(140, 1), .blitz), (nil, .untimed),
        ]
        for (clock, speed) in expected { #expect(GameSpeed.of(clock) == speed) }
        #expect(ClockSetting?.none.timeLabel == "Untimed")
        #expect(clock(15)?.label == "15s+0")
    }

    @Test func labelsAndLookups() {
        #expect(clock(300, 3)?.longLabel == "5 min + 3 s per move")
        #expect(clock(60)?.longLabel == "1 min per side")
        #expect(clock(1800)?.longLabel == "30 min per side")
        #expect(clock(900, 10)?.longLabel == "15 min + 10 s per move")
        #expect(clock(45)?.longLabel == "45 s per side")
        #expect(ClockSetting.preset("5+3") == clock(300, 3) && ClockSetting.preset("10+5") == nil)
        #expect(clock(300, 3)?.isPreset == true && clock(300, 2)?.isPreset == false)
    }
}

/// The label parts of timeClass.test.ts and features/game/local/support.test.ts
@Suite struct GameTextTests {
    @Test func materialAndInitials() {
        #expect(GameText.material("8/8/4k3/8/8/2K5/8/8 w - - 0 1") == "Only kings left")
        #expect(GameText.material("8/8/4k3/8/8/2K5/8/5N2 w - - 0 1") == "King and knight vs king")
        #expect(GameText.material("8/8/4kb2/8/8/2K5/8/8 w - - 0 1") == "King and bishop vs king")
        #expect(GameText.initials("martin_k") == "MK")
        #expect(GameText.initials("knightowl_88") == "KN")
        #expect(GameText.initials("88") == "?")
    }

    @Test func studyTime() {
        #expect(GameText.studySeconds(startFEN: FEN.initial) == 0)
        #expect(
            GameText.studySeconds(startFEN: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3") == 30)
        #expect(
            GameText.studySeconds(startFEN: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 3 7") == 0,
            "the counters do not matter")
    }

    @Test func undoToastNumbersThePlies() {
        #expect(GameText.numbered("Bxb5+", ply: 21) == "11.Bxb5+")
        #expect(GameText.numbered("Nbd7", ply: 22) == "11…Nbd7")
        #expect(
            GameText.tookBack(["Bxb5+", "Nbd7"], firstPly: 21, startPly: 0) == "Took back 11.Bxb5+ and 11…Nbd7.")
        #expect(GameText.tookBack(["Nbd7"], firstPly: 1, startPly: 21) == "Took back 11…Nbd7.")
        #expect(GameText.tookBack([], firstPly: 1, startPly: 0) == "Took back your last move.")
    }

    @Test func selectedKing() throws {
        let both = try Chess(fen: ChessTests.kiwipete)
        #expect(GameText.castlingHint(both, selected: sq("e1")) == "King selected · castling both ways is legal")
        #expect(
            GameText.castlingHint(both, selected: sq("e8")) == nil
                && GameText.castlingHint(both, selected: sq("a1")) == nil)
        let long = try Chess(fen: "4k3/8/8/8/8/8/8/R3K3 w Q - 0 1")
        #expect(GameText.castlingHint(long, selected: sq("e1")) == "King selected · castling long is legal")
        let short = try Chess(fen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1")
        #expect(GameText.castlingHint(short, selected: sq("e1")) == "King selected · castling short is legal")
    }
}
