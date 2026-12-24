import Foundation
import Testing

@testable import RCChess

/// packages/chess-analysis/src/{codec,winpct}.test.ts: what the apps read.
@Suite struct ReviewCodecTests {
    @Test func judgements() {
        #expect(Judgement.allCases.map(\.rawValue) == Array(1...12))
        #expect(String(Judgement.allCases.map(\.character)) == "BGbEgkFNIMSX")
        #expect(
            Judgement.allCases.allSatisfy { Judgement(character: $0.character) == $0 && Judgement(key: $0.key) == $0 })
        #expect(Judgement(character: ".") == nil && Judgement(character: "Z") == nil && Judgement(key: "none") == nil)
        #expect(Judgement.great.label == "Great" && Judgement.miss.key == "miss")
    }

    @Test func winPercent() {
        func near(_ evaluation: Int, _ percent: Double) -> Bool {
            abs(Evaluation(rawValue: evaluation).winPercent - percent) <= 0.01
        }
        #expect(near(0, 50) && near(100, 59.1) && near(300, 75.11) && near(1_000, 97.54))
        #expect(near(-1_000, 2.46) && near(-100, 40.9) && near(9_999, 97.54) && near(-2_500, 2.46))
        #expect(near(29_999, 97.54) && near(-29_999, 2.46) && near(30_000, 97.54) && near(-29_988, 2.46))
        for score in [0, 35, 100, 437, 1_000] {
            let (white, black) = (Evaluation(rawValue: score), Evaluation(rawValue: -score))
            #expect(abs(white.winPercent + black.winPercent - 100) < 1e-9)
        }
        #expect(Evaluation(rawValue: 0).whiteShare == 50 && Evaluation(rawValue: 100).whiteShare == 59.1)
    }

    @Test func scores() {
        #expect(Evaluation(rawValue: 120).seen(by: .black).rawValue == -120)
        #expect(Evaluation(rawValue: 29_997).movesToMate == 3 && Evaluation(rawValue: -29_988).movesToMate == 12)
        #expect(Evaluation(rawValue: 9_999).movesToMate == nil && Evaluation(rawValue: -30_000).movesToMate == 0)
        #expect(
            Evaluation(rawValue: 36).text(for: .white) == "+0.4" && Evaluation(rawValue: 36).text(for: .black) == "−0.4"
        )
        #expect(
            Evaluation(rawValue: 29_997).text(for: .white) == "M3"
                && Evaluation(rawValue: 29_997).text(for: .black) == "−M3")
        // JavaScript's `(cp / 100).toFixed(1)`
        let texts = [
            (0, "0.0"), (4, "0.0"), (5, "0.1"), (14, "0.1"), (15, "0.1"), (25, "0.3"), (35, "0.3"), (45, "0.5"),
            (75, "0.8"), (85, "0.8"), (95, "0.9"), (99, "1.0"), (125, "1.3"), (225, "2.3"), (250, "2.5"), (325, "3.3"),
            (995, "9.9"), (1005, "10.1"), (1015, "10.2"), (9999, "100.0"),
        ]
        for (score, text) in texts {
            #expect(Evaluation(rawValue: score).text(for: .white) == "+\(text)", "\(score)")
        }
        let words = [
            30: "About level", 80: "About level", 81: "White is better", 251: "White is winning",
            -400: "Black is winning",
            -100: "Black is better", -80: "About level", 30_000: "Checkmate", -30_000: "Checkmate",
            29_997: "White is winning",
        ]
        for (score, text) in words { #expect(Evaluation(rawValue: score).words == text, "\(score)") }
    }

    @Test func gradesAreReadOnlyWhenGraded() {
        let (running, done) = (ReviewFixture.running.grades, ReviewFixture.game.grades)
        #expect(
            running.judgement(of: 0) == .book && running.judgement(of: 19) == .book && running.judgement(of: 20) == nil)
        #expect(running.evaluation(at: 20)?.rawValue == 20 && running.evaluation(at: 21) == nil)
        #expect(done.judgement(of: 36) == .miss && done.judgement(of: 40) == .blunder && done.judgement(of: -1) == nil)
        #expect(done.bestMove(before: 36) == "f1f5" && running.bestMove(before: 36) == nil)
        let padded = GameGrades(
            gradedPlies: 2, totalPlies: 6, evals: [15, 30, 25], best: "e2e4 - - -", judgements: "k.....")
        #expect(padded.bestMove(before: 1) == nil && padded.judgement(of: 1) == nil)
    }

    @Test func liveUpdates() {
        let grades = GameGrades(
            gradedPlies: 2, totalPlies: 6, evals: [15, 30, 25], best: "e2e4 e7e5", judgements: "kk")
        let update = GameGrades.Update(
            from: 2, gradedPlies: 4, totalPlies: 6, evals: [25, 40, -10], best: "g1f3 b8c6", judgements: "bX")
        #expect(
            grades.merging(update)
                == .updated(
                    GameGrades(
                        gradedPlies: 4, totalPlies: 6, evals: [15, 30, 25, 40, -10], best: "e2e4 e7e5 g1f3 b8c6",
                        judgements: "kkbX")))

        let padded = GameGrades(
            gradedPlies: 2, totalPlies: 6, evals: [15, 30, 25], best: "e2e4 e7e5 - - - -", judgements: "kk....")
        let overlap = GameGrades.Update(
            from: 1, gradedPlies: 4, totalPlies: 6, evals: [30, 26, 40, -10], best: "e7e5 g1f3 b8c6", judgements: "kbX")
        #expect(
            padded.merging(overlap)
                == .updated(
                    GameGrades(
                        gradedPlies: 4, totalPlies: 6, evals: [15, 30, 26, 40, -10], best: "e2e4 e7e5 g1f3 b8c6 - -",
                        judgements: "kkbX..")))

        func changed(_ change: (inout GameGrades.Update) -> Void) -> GameGrades.Merged {
            var other = update
            change(&other)
            return grades.merging(other)
        }
        #expect(changed { $0.gradedPlies = 2 } == .stale && changed { $0.gradedPlies = 1 } == .stale)
        #expect(changed { $0.from = 3 } == .gap && changed { $0.from = -1 } == .gap)
        let short = GameGrades(gradedPlies: 2, totalPlies: 6, evals: [], best: "", judgements: "")
        #expect(
            short.merging(update)
                == .updated(
                    GameGrades(
                        gradedPlies: 4, totalPlies: 6, evals: [0, 0, 25, 40, -10], best: "- - g1f3 b8c6",
                        judgements: "..bX")))
    }
}

/// apps/web/features/review/model.test.ts and the reasons of packages/chess-analysis/src/text/units.test.ts
@Suite struct ReviewModelTests {
    let game = ReviewFixture.game
    let line = ReviewFixture.game.line
    let blackStarts = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"

    @Test func replay() throws {
        #expect(line.fens.count == 55 && line.moves.map(\.san).joined(separator: " ") == game.sans)
        #expect(line.fens.last == game.finalFEN && line.mover(of: 0) == .white)
        let clean = ReviewFixture.clean.line
        #expect(clean.checks.last == sq("e8") && clean.fens.last == ReviewFixture.clean.finalFEN)
        let broken = try #require(GameLine(startFEN: FEN.initial, startPly: 0, moves: "e2e4 e7e5 e1e8 g1f3"))
        #expect(broken.moves.count == 2 && broken.fens.count == 3)
        #expect(GameLine(startFEN: "x", startPly: 0, moves: "") == nil)
    }

    @Test func labels() throws {
        #expect(line.text(of: 36) == "19.Qd2" && line.text(of: 35) == "18…Bg3" && line.number(of: 36) == 19)
        let legend = try #require(
            GameLine(
                startFEN: "r3kb1r/p2nqppp/5n2/1B2p1B1/4P3/1Q6/PPP2PPP/R3K2R w KQkq - 1 12", startPly: 22,
                moves: "b5a4 a8b8"))
        #expect(legend.text(of: 0) == "12.Ba4" && legend.text(of: 1) == "12…Rb8")
        let black = try #require(GameLine(startFEN: blackStarts, startPly: 1, moves: "e7e5"))
        #expect(black.mover(of: 0) == .black && black.text(of: 0) == "1…e5")
        #expect(line.positionLabel(after: 36) == "After 19.Qd2" && line.positionLabel(after: -1) == "Start position")
        #expect(line.clamped(999) == 53 && line.clamped(-7) == -1 && line.clamped(5) == 5)
    }

    @Test func rows() throws {
        let rows = line.rows(game.grades)
        #expect(rows.count == 27 && rows[18].black?.text == "19…Bh7")
        #expect(rows[18].white == .init(ply: 36, san: "Qd2", text: "19.Qd2", judgement: .miss))
        #expect(line.rows(ReviewFixture.running.grades)[18].white?.judgement == nil)
        let black = try #require(GameLine(startFEN: blackStarts, startPly: 1, moves: "e7e5 g1f3")).rows()
        #expect(black[0].white == nil && black[0].black?.text == "1…e5" && black[1].white?.text == "2.Nf3")
    }

    @Test func strip() throws {
        func plies(_ ply: Int) -> [Int] { line.strip(around: ply, game.grades).map(\.ply) }
        #expect(plies(36) == Array(33...39) && plies(0) == Array(0...6) && plies(53) == Array(47...53))
        #expect(plies(-1) == Array(0...6))
        let short = try #require(GameLine(startFEN: FEN.initial, startPly: 0, moves: "e2e4 e7e5"))
        #expect(short.strip(around: 1).count == 2)
        #expect(try #require(GameLine(startFEN: FEN.initial, startPly: 0, moves: "")).strip(around: 0).isEmpty)
    }

    @Test func reasons() {
        func reason(_ judgement: Judgement, _ best: String? = "Rxf5", _ win: Double = 75, _ missed: String? = nil)
            -> String
        {
            ReviewText.reason(judgement, best: best, winBefore: win) { missed }
        }
        #expect(reason(.book) == "Known opening theory." && reason(.forced) == "The only legal move.")
        #expect(reason(.best) == "The engine’s top choice." && reason(.brilliant) == "A sound sacrifice.")
        #expect(reason(.excellent) == "Almost as good as the engine’s move, Rxf5.")
        #expect(reason(.excellent, nil) == "Almost as good as the engine’s move.")
        #expect(reason(.good) == "Fine; Rxf5 was a little better.")
        for error in [Judgement.inaccuracy, .mistake, .blunder] {
            #expect(reason(error) == "Engine preferred Rxf5." && reason(error, nil) == "The engine had a better move.")
        }
        #expect(reason(.miss) == "Missed Rxf5." && reason(.miss, nil) == "Missed a chance here.")
        #expect(reason(.miss, "Rxf5", 75, ", a mate in 2") == "Missed Rxf5, a mate in 2.")
        #expect(reason(.great, nil, 80) == "The only move that keeps the win.")
        #expect(reason(.great, nil, 52) == "The only move that keeps the draw.")
        #expect(reason(.great, nil, 33) == "The only move that keeps the hold.")
    }

    @Test func reasonsFromTheBoard() {
        #expect(ReviewText.reason(line, game.grades, ply: 0) == "Known opening theory.")
        #expect(ReviewText.reason(line, game.grades, ply: 36) == "Missed Rxf5, which wins a bishop.")
        #expect(ReviewText.reason(line, ReviewFixture.running.grades, ply: 36) == "Still analysing this move.")
        #expect(ReviewText.reason(line, nil, ply: 0) == "Still analysing this move.")
        var mate = game.grades
        mate.evals[36] = 29_997
        #expect(ReviewText.reason(line, mate, ply: 36) == "Missed Rxf5, a mate in 3.")
        mate.evals[36] = -29_997
        #expect(ReviewText.reason(line, mate, ply: 36) == "Missed Rxf5, which wins a bishop.")
    }

    @Test func progress() {
        typealias Progress = ReviewText.Progress
        func values(_ progress: Progress) -> [Int] { [progress.percent, progress.movesDone, progress.moves] }
        #expect(values(Progress(gradedPlies: 20, totalPlies: 54)) == [37, 10, 27])
        #expect(values(Progress(gradedPlies: 45, totalPlies: 121)) == [37, 23, 61])
        #expect(values(Progress(gradedPlies: 0, totalPlies: 54)) == [0, 1, 27])
        #expect(values(Progress(gradedPlies: 0, totalPlies: 0)) == [0, 0, 0])
        let writing = [(0, 0), (0, 4), (1, 4), (2, 4), (3, 4), (4, 4), (9, 4)]
            .map { Progress(gradedPlies: 54, totalPlies: 54, writing: $0).percent }
        #expect(writing == [95, 95, 96, 97, 98, 99, 99])
        let shares = [(23, 40), (7, 8), (1, 200), (29, 40)].map {
            Progress(gradedPlies: $0.0, totalPlies: $0.1).percent
        }
        #expect(shares == [57, 88, 1, 73])
    }

    @Test func failures() {
        func text(_ start: Int, _ total: Int, _ failed: Int) -> String {
            ReviewText.failure(startPly: start, totalPlies: total, failedAtPly: failed)
        }
        #expect(text(0, 54, 31) == "The engine stopped at move 16 of 27. Moves 1 to 15 are graded below.")
        #expect(text(0, 54, 20) == "The engine stopped at move 11 of 27. Moves 1 to 10 are graded below.")
        #expect(text(0, 54, 3) == "The engine stopped at move 2 of 27. Move 1 is graded below.")
        #expect(text(0, 54, 0) == "The engine stopped at move 1 of 27. No move was graded before it stopped.")
        #expect(text(18, 16, 6) == "The engine stopped at move 13 of 17. Moves 10 to 12 are graded below.")
    }

    @Test func counts() throws {
        let rows = GameGrades.countRows(white: game.whiteCounts, black: game.blackCounts, you: .white)
        #expect(
            rows.map(\.judgement)
                == [.brilliant, .great, .best, .excellent, .good, .book, .inaccuracy, .mistake, .miss, .blunder])
        #expect(rows[2] == .init(judgement: .best, yours: 5, opponents: 6))
        let clean = ReviewFixture.clean
        let cleanRows = GameGrades.countRows(white: clean.whiteCounts, black: clean.blackCounts, you: .white)
        #expect(cleanRows.map(\.judgement).firstIndex(of: .forced) == 6 && cleanRows.count == 11)
        let flipped = GameGrades.countRows(white: game.whiteCounts, black: game.blackCounts, you: .black)
        #expect(flipped[2] == .init(judgement: .best, yours: 6, opponents: 5))
    }

    @Test func graph() {
        let white = EvaluationGraph(game.grades, line: line, viewer: .white)
        #expect(
            white.points.count == 55 && white.points[0].x == 0 && white.points[54].x == 1 && white.points[0].y < 0.5)
        #expect(white.ticks.map(\.ply) == [32, 36, 40, 44])
        #expect(white.ticks.map(\.judgement) == [.inaccuracy, .miss, .blunder, .inaccuracy])
        let black = EvaluationGraph(game.grades, line: line, viewer: .black)
        #expect(zip(white.points, black.points).allSatisfy { abs($0.y + $1.y - 1) < 1e-9 })
        #expect(EvaluationGraph.x(27, of: 54) == 0.5)
        #expect(EvaluationGraph(ReviewFixture.running.grades, line: line, viewer: .white).points.count == 21)
        let long = GameGrades(
            gradedPlies: 400, totalPlies: 400, evals: (0...400).map { $0 % 2 == 0 ? -30 : 30 }, best: "", judgements: ""
        )
        let points = EvaluationGraph(long, line: line, viewer: .white).points
        #expect(points.count <= 241 && points.last?.x == 1)
    }
}

/// apps/web/features/review/moments.test.ts
@Suite struct MomentRunTests {
    let line = ReviewFixture.game.line

    func run(_ index: Int, _ moves: String...) throws -> MomentRun {
        var run = MomentRun(ReviewFixture.moments[index], in: line)
        for uci in moves {
            let accepted = run.play(try #require(UCIMove(uci)))
            #expect(accepted, "\(uci)")
        }
        return run
    }

    @Test func tries() throws {
        #expect(try run(0, "d1c1").result == .found && run(0, "c3d5", "d1c1").result == .foundRetry)
        #expect(try run(0, "c3d5").result == nil && run(0, "c3d5").wrongTries == 1 && run(0, "c3d5").isAsking)
        var wide = ReviewFixture.moments[0]
        wide.accept = ["D1C1", "e3d4"]
        var other = MomentRun(wide, in: line)
        other.play(UCIMove("e3d4")!)
        #expect(other.result == .found && other.board.arrow == UCIMove("d1c1") && other.board.badge == nil)
        #expect(other.note == "You found it: Bd4 is as good as the engine’s Qc1. In the game you played b3.")
        var again = other
        let played = again.play(UCIMove("d1c1")!)
        #expect(!played && again == other, "answered")
        var illegal = try run(0)
        let accepted = illegal.play(UCIMove("a1a8")!)
        #expect(!accepted && illegal.wrongTries == 0)
    }

    @Test func promotionPiecesCount() throws {
        let game = try #require(GameLine(startFEN: "8/4P1k1/8/8/8/8/8/4K3 w - - 0 1", startPly: 0, moves: "e1e2"))
        let moment = KeyMoment(
            ply: 0, moveLabel: "1.", judgement: .miss, playedSAN: "Ke2", bestUCI: "E7E8Q", bestSAN: "e8=Q",
            accept: ["E7E8Q"], line: "")
        var knight = MomentRun(moment, in: game)
        knight.play(UCIMove("e7e8n")!)
        #expect(knight.result == nil && knight.wrongTries == 1)
        knight.play(UCIMove("e7e8q")!)
        #expect(
            knight.result == .foundRetry
                && knight.phase == .found(LineMove.line(from: game.fens[0], ["e7e8q"])[0], isBest: true))
    }

    @Test func boards() throws {
        let ask = try run(0)
        #expect(ask.board.fen == line.fens[32] && ask.board.mover == .white && ask.board.marks.isEmpty)
        #expect(ask.board.lastMove == .init(from: line.moves[31].from, to: line.moves[31].to))
        #expect(ask.caption == "Before move 17 · White to move" && ask.evaluatedPosition == 32 && ask.note == nil)

        let tried = try run(0, "c3d5")
        #expect(tried.board.marks == [sq("c3"): .wrongFrom, sq("d5"): .wrongTo] && tried.board.fen == ask.board.fen)
        #expect(tried.board.mover == .white)
        #expect(tried.note == "Not quite: Nd5 isn’t the move here. Try again, or reveal the answer.")

        let found = try run(0, "d1c1")
        #expect(found.board.mover == nil && found.board.lastMove == .init(from: sq("d1"), to: sq("c1")))
        #expect(found.board.badge == .init(kind: .best, square: sq("c1")) && found.board.marks == [sq("c1"): .solved])
        #expect(
            found.board.arrow == nil && found.caption == "You found Qc1" && FEN.sideToMove(found.board.fen) == .black)
        #expect(found.note == "You found it: Qc1 is the engine’s move. In the game you played b3.")

        var reveal = try run(1)
        reveal.reveal()
        #expect(reveal.result == .revealed && reveal.board.fen == line.fens[37] && reveal.evaluatedPosition == 37)
        #expect(reveal.board.lastMove == .init(from: sq("d1"), to: sq("d2")) && reveal.board.arrow == UCIMove("f1f5"))
        #expect(reveal.playedBadge?.square == sq("d2") && reveal.playedBadge?.judgement == .miss)
        #expect(reveal.caption == "After 19.Qd2 · arrow shows Rxf5" && ask.playedBadge == nil)
        #expect(
            reveal.header(index: 1, of: 3) == "Moment 2 of 3 · Move 19"
                && reveal.playedLine == "You played 19.Qd2 · Miss")
    }

    @Test func theEnginesLine() throws {
        var run = try run(1)
        run.showLine()
        #expect(run.phase == .asking && run.wait == nil, "not before an answer")
        run.reveal()
        run.showLine()
        #expect(run.caption == "Best line from move 19" && run.board.fen == line.fens[36] && run.board.mover == nil)
        #expect(run.wait == .milliseconds(600))
        run.advance()
        run.advance()
        #expect(run.caption == "Best line · Rxf5 Bh2+" && run.board.check == sq("g1"))
        #expect(run.board.lastMove == .init(from: sq("g3"), to: sq("h2")))
        run.advance()
        #expect(run.caption == "Best line · Rxf5 Bh2+ Kh1" && run.wait == nil)
        run.advance()
        #expect(run.phase == .line(3))
        run.showLine(atOnce: true)
        #expect(run.phase == .line(3) && run.wait == nil && run.result == .revealed)
        #expect(
            LineMove.line(from: line.fens[36], ["f1f5", "a1a8"]).count == 1
                && LineMove.line(from: "x", ["e2e4"]).isEmpty)
    }

    @Test func theWalk() {
        #expect(MomentRun.start(saved: nil, isCompleted: false, count: 3) == 0)
        #expect(MomentRun.start(saved: 2, isCompleted: false, count: 3) == 2)
        #expect(MomentRun.start(saved: 3, isCompleted: false, count: 3) == 2)
        #expect(MomentRun.start(saved: 2, isCompleted: true, count: 3) == 0)
        #expect(MomentRun.firstOpen([.found, nil, .revealed]) == 1 && MomentRun.firstOpen([.found]) == nil)
        var earlier = MomentRun(ReviewFixture.moments[0], in: line, result: .revealed)
        earlier.play(UCIMove("d1c1")!)
        #expect(earlier.result == .revealed, "the first answer stays")
    }
}
