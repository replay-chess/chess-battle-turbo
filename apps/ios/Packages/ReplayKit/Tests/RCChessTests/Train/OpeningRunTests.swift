import Foundation
import RCTestSupport
import Testing

@testable import RCChess

/// chess-training/src/opening/{accept,line,user-color}.test.ts and components/learn/LineDrill.test.ts
@Suite struct OpeningRunTests {
    static let fixtures = "packages/chess-fixtures/learn/"

    static func italian() throws -> OpeningLine {
        let path = "apps/web/content/openings/notes/italian-game.json"
        let moves: String = try Fixture.part(of: path, "drillLine")
        let notes: [String] = try Fixture.part(of: path, "notes")
        return try #require(
            OpeningLine(
                name: "Italian Game", moves: moves.split(separator: " ").map(String.init), ideas: notes,
                intro: "Open Games: intro.", side: .white))
    }

    @Test func theItalianLine() throws {
        let line = try Self.italian()
        let finalFEN: String = try Fixture.part(of: Self.fixtures + "italian-drill.json", "finalFen")
        let moves: String = try Fixture.part(of: Self.fixtures + "italian-drill.json", "drillLine")
        let own: Int = try Fixture.part(of: Self.fixtures + "italian-drill.json", "userMoves")
        #expect(line.moves.map(\.uci).joined(separator: " ") == moves && line.moves.last?.fen == finalFEN)
        #expect(OpeningRun(line, at: 0).progress == (0, own))
        #expect(OpeningLine.text(line.moves.prefix(5).map(\.san)) == "1.e4 e5 2.Nf3 Nc6 3.Bc4")
    }

    @Test func aCleanRun() throws {
        let line = try Self.italian()
        var run = OpeningRun(line, at: 1_000)
        var now = 1_000
        while !run.isComplete {
            now += 500
            if run.isMembersTurn {
                #expect(run.wait == nil && run.play(line.moves[run.ply].uci, at: now) == .exact)
            } else {
                #expect(run.wait == .milliseconds(400))
                run.advance(at: now)
            }
        }
        #expect(run.board.fen == line.moves.last?.fen && run.board.mover == nil && run.wait == nil)
        #expect(run.result == .init(mistakes: 0, hintsUsed: 0, time: 5_000) && run.result?.grade == .good)
        #expect(run.progressLabel == "5 of 5 White moves")
    }

    @Test func aWrongMoveSlidesBack() throws {
        var run = OpeningRun(try Self.italian(), at: 0)
        run.play("e2e4", at: 1)
        run.advance(at: 2)
        let fen = run.board.fen
        #expect(run.play("b1c3", at: 3) == .wrong)
        let words = "Nc3 is a fine move, but it isn't the Italian. 2.Nf3 develops with tempo: it attacks e5."
        #expect(run.mistakes == 1 && run.ply == 2 && run.notice == words && !run.isMembersTurn)
        #expect(run.board.marks == [sq("b1"): .wrongFrom, sq("c3"): .wrongTo] && run.wait == .milliseconds(600))
        run.advance(at: 4)
        #expect(
            run.board.fen == fen && run.isMembersTurn && run.notice == words, "the words stay until the next action")
        var hinted = run
        hinted.showMove()
        #expect(hinted.notice == nil)
        run.play("g1f3", at: 5)
        #expect(run.notice == nil && run.mistakes == 1)
    }

    @Test func showTheMoveCountsOncePerMove() throws {
        var run = OpeningRun(try Self.italian(), at: 0)
        run.showMove()
        run.showMove()
        #expect(run.hintsUsed == 1 && run.board.arrow == UCIMove("e2e4"))
        run.play("e2e4", at: 10)
        #expect(!run.showsMove && run.board.arrow == nil)
        #expect(OpeningRun.Result(mistakes: 0, hintsUsed: 1, time: 0).grade == .hard)
    }

    @Test func anIllegalMoveIsIgnored() throws {
        var run = OpeningRun(try Self.italian(), at: 0)
        let before = run
        #expect(run.play("e2e5", at: 1) == nil && run.play("e7e5", at: 1) == nil && run.play("xx", at: 1) == nil)
        #expect(run == before)
    }

    @Test func ideas() throws {
        var run = OpeningRun(try Self.italian(), at: 0)
        #expect(run.idea == "Open Games: intro.")
        run.play("e2e4", at: 1)
        #expect(run.idea == "1.e4 takes the centre and opens lines for the queen and bishop.")
    }

    @Test func aBlackLineStartsWithWhitesMove() throws {
        let line = try #require(
            OpeningLine(name: "Philidor Defense", moves: ["e2e4", "e7e5", "g1f3", "d7d6"], side: .black))
        var run = OpeningRun(line, at: 0)
        #expect(!run.isMembersTurn && run.wait == .milliseconds(400))
        run.advance(at: 400)
        #expect(run.ply == 1 && run.isMembersTurn && run.progress == (0, 2) && run.board.mover == .black)
    }

    @Test func linesThatCannotBeDrilled() {
        #expect(OpeningLine(name: "x", moves: ["e2e4", "e7e5", "g1f3"], side: .white) == nil, "too short")
        #expect(OpeningLine(name: "x", moves: ["e2e4", "e7e5", "g1f3", "g1f3"], side: .white) == nil, "not legal")
    }

    struct Pair: Decodable {
        var a: [String]
        var b: [String]
        var sameEpd: Bool
    }

    /// The board reached the position before the last move by another order.
    @Test func transpositions() throws {
        let pairs: [Pair] = try Fixture.part(of: Self.fixtures + "transpositions.json", "pairs")
        #expect(pairs.count == 3)
        for pair in pairs {
            let line = try #require(
                OpeningLine(name: "Test Line", moves: pair.b, side: pair.b.count % 2 == 1 ? .white : .black))
            if pair.sameEpd {
                let board = try ChessRules.replay(startFEN: FEN.initial, moves: pair.a.dropLast()).chess.fen
                let judged = try #require(line.judge(pair.a[pair.a.count - 1], in: board, at: pair.b.count - 1))
                #expect(judged.verdict == .transposition)
            } else {
                let ply = try #require(zip(pair.a, pair.b).enumerated().first { $1.0 != $1.1 }?.offset)
                let judged = line.judge(pair.a[ply], in: line.moves[ply - 1].fen, at: ply)
                #expect(judged?.verdict == .wrong)
            }
        }
    }

    @Test func shortNames() throws {
        for (name, short) in [
            ("Italian Game", "Italian"), ("Sicilian Defense: Najdorf Variation, English Attack", "Sicilian"),
            ("Ruy Lopez", "Ruy Lopez"), ("Queen's Gambit Declined", "Queen's Gambit Declined"),
            ("English Opening", "English"),
        ] {
            let line = try #require(OpeningLine(name: name, moves: ["e2e4", "e7e5", "g1f3", "b8c6"], side: .white))
            #expect(line.shortName == short)
        }
    }
}
