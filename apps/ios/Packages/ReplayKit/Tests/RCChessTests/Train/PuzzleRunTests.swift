import Foundation
import RCTestSupport
import Testing

@testable import RCChess

/// apps/web/features/train/machine.test.ts, chess-training/src/mates.test.ts. The three items are those of
/// packages/contracts/src/http/fixtures/p05.ts.
@Suite struct PuzzleRunTests {
    struct Item {
        var fen: String
        var setup: [String] = []
        var solution: [String]
        var accept: [String] = []
        var texts: PuzzleTexts
        var gameMove: String?
        var namesBest = false
    }

    /// Qc1 Nxe3 Qxe3; the member played b3.
    static let queen = Item(
        fen: "r2r2k1/p1q2pp1/2pb1n1p/5b2/2n5/2NNB2P/PPP1BPP1/R2Q1RK1 w - - 0 17", solution: ["d1c1", "c4e3", "c1e3"],
        texts: PuzzleTexts(
            hint: "Which piece can guard e3 without blocking anything?",
            correct: "Qc1 keeps the queen ready to recapture on e3, so you avoid doubled e-pawns.",
            gameMoveAgain: "b3 is what you played.", verified: true),
        gameMove: "b2b3")
    /// Rxf5 Bh2+ Kh1; the member played Qd2.
    static let rook = Item(
        fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19", solution: ["f1f5", "g3h2", "g1h1"],
        texts: PuzzleTexts(
            hint: "Look at your rook on f1.", correct: "Rxf5 wins the bishop.",
            gameMoveAgain: "Qd2 is what you played. After Bxd3 the bishop gets away.", verified: true),
        gameMove: "d1d2")
    /// Qd5, then Nc7+ Kd8 Nxd5.
    static let fork = Item(
        fen: "r2qkbnr/pp3ppp/8/1N6/8/8/PPPP1PPP/R1BQKB1R b KQkq - 0 1", setup: ["d8d5"],
        solution: ["b5c7", "e8d8", "c7d5"],
        texts: PuzzleTexts(
            hint: "Your knight can give check from two squares.", correct: "Nc7+ hits the king and the queen.",
            verified: true))

    func prepare(_ item: Item) throws -> PreparedPuzzle {
        try #require(PreparedPuzzle(fen: item.fen, setup: item.setup, solution: item.solution, accept: item.accept))
    }

    func start(_ item: Item) throws -> PuzzleRun {
        PuzzleRun(try prepare(item), texts: item.texts, gameMove: item.gameMove, namesBestMove: item.namesBest)
    }

    // MARK: Prepare and judge

    @Test func preparing() throws {
        let fork = try prepare(Self.fork)
        #expect(fork.setup?.san == "Qd5" && fork.line.map(\.san) == ["Nc7+", "Kd8", "Nxd5"])
        #expect(fork.side == .white && fork.line[0].check == sq("e8"))
        let queen = try prepare(Self.queen)
        #expect(queen.setup == nil && queen.baseFEN == Self.queen.fen)
    }

    @Test func brokenItems() {
        let fen = Self.queen.fen
        #expect(PreparedPuzzle(fen: fen, solution: ["a1a8"]) == nil)
        #expect(PreparedPuzzle(fen: Self.fork.fen, setup: ["e2e4"], solution: Self.fork.solution) == nil)
        #expect(
            PreparedPuzzle(fen: "not a fen", solution: ["d1c1"]) == nil && PreparedPuzzle(fen: fen, solution: []) == nil
        )
        #expect(PreparedPuzzle(fen: fen, solution: ["d1c1"], accept: ["a1a8"])?.accepted.isEmpty == true)
    }

    @Test func judging() throws {
        let puzzle = try #require(PreparedPuzzle(fen: Self.queen.fen, solution: ["d1c1"], accept: ["d1d2", "d1e1"]))
        #expect(puzzle.judge("D1C1", at: 0) == .best && puzzle.judge("d1d2", at: 0) == .accepted)
        #expect(puzzle.judge("b2b3", at: 0) == .wrong && puzzle.judge("d1c1", at: 3) == .wrong)
        let promotion = try #require(PreparedPuzzle(fen: "8/4P3/8/8/8/8/k7/7K w - - 0 1", solution: ["e7e8q"]))
        #expect(promotion.judge("e7e8q", at: 0) == .best && promotion.judge("e7e8n", at: 0) == .wrong)
        #expect(promotion.judge("e7e8", at: 0) == .wrong)
    }

    @Test func anyMateIsRightWhereTheStoredMoveMates() throws {
        let mate = try #require(
            PreparedPuzzle(fen: "7k/5ppp/8/8/8/8/5PPP/RR4K1 b - - 0 1", setup: ["h8g8"], solution: ["a1a8"]))
        #expect(mate.judge("a1a8", at: 0) == .best && mate.judge("b1b8", at: 0) == .accepted)
        #expect(mate.judge("a1a7", at: 0) == .wrong)
        let quiet = try #require(PreparedPuzzle(fen: "6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1", solution: ["a1a2"]))
        #expect(quiet.judge("b1b8", at: 0) == .wrong, "no alternative where the stored move does not mate")
        let promotion = try #require(PreparedPuzzle(fen: "k7/2P5/1K6/8/8/8/8/8 w - - 0 1", solution: ["c7c8q"]))
        #expect(promotion.judge("c7c8r", at: 0) == .accepted && promotion.judge("c7c8", at: 0) == .wrong)
    }

    // MARK: Runs

    @Test func aCleanPuzzle() throws {
        var run = try start(Self.fork)
        #expect(run.phase == .setup && run.wait == .milliseconds(400) && run.status == "Watch the last move…")
        #expect(run.board().fen == Self.fork.fen && run.board().mover == nil)
        run.advance()
        #expect(run.status == "White to move" && run.board().mover == .white)
        #expect(run.board().lastMove == .init(from: sq("d8"), to: sq("d5")))
        run.play("b5c7")
        #expect(run.phase == .reply && run.wait == .milliseconds(450) && run.board().mover == nil)
        #expect(run.status == "Good. Black replies…")
        run.advance()
        #expect(run.status == "Keep going: White to move")
        run.play("c7d5")
        #expect(run.phase == .graded && run.status == "Correct." && run.wait == nil)
        #expect(run.record == SolveRecord() && run.gradeNote == "Solved first time. Pick Easy if it felt instant.")
        #expect(run.board().marks == [sq("d5"): .solved] && run.board().badge == .init(kind: .best, square: sq("d5")))
        #expect(run.note == ExerciseNote(Self.fork.texts.correct, tone: .good, verified: true))
    }

    @Test func hints() throws {
        var run = try start(Self.rook)
        #expect(run.hintButton == ("Hint", true))
        run.showHint()
        #expect(run.board().ring == sq("f1") && run.board().arrow == nil && run.hintButton == ("Show Arrow", true))
        #expect(run.note?.text == Self.rook.texts.hint && run.hintNote == "Hint used · counts as Hard")
        run.showHint()
        #expect(run.board().arrow == UCIMove("f1f5") && run.hintButton == ("Hint Used", false))
        #expect(run.note?.text == "\(Self.rook.texts.hint) The arrow shows the move.")
        let before = run
        run.showHint()
        #expect(run == before)
        run.play("f1f5")
        run.advance()
        run.play("g1h1")
        #expect(run.record.suggested == .hard && run.record.score == 0.5 && !run.record.firstTry)
        #expect(run.gradeNote == "Solved with a hint, so Hard is suggested.")
    }

    @Test func wrongMoves() throws {
        var run = try start(Self.rook)
        run.play("d1d2")
        #expect(run.phase == .wrong && run.status == "Not quite." && run.wrongMoves == ["d1d2"])
        #expect(run.note == ExerciseNote(Self.rook.texts.gameMoveAgain ?? "", tone: .bad, verified: true))
        #expect(run.board().marks == [sq("d1"): .wrongFrom, sq("d2"): .wrongTo] && run.board().mover == nil)
        #expect(run.showsStreakReset)
        run.tryAgain()
        #expect(run.phase == .solve && run.board().fen == Self.rook.fen)
        run.play("a2a3")
        #expect(run.note == ExerciseNote("Not the move. \(Self.rook.texts.hint)", tone: .bad, verified: false))
        run.tryAgain()
        run.play("f1f5")
        run.advance()
        run.play("g1h1")
        #expect(run.record.suggested == .again && run.record.score == 0)
        #expect(run.gradeNote == "2 wrong tries, so Again is suggested.")
    }

    @Test func theSolutionPlaysToTheEnd() throws {
        var run = try start(Self.queen)
        run.play("b2b3")
        run.showSolution()
        #expect(run.phase == .solution && run.board().fen == Self.queen.fen, "the wrong move is taken back")
        #expect(run.status == "Here is the solution" && run.wait == .milliseconds(600))
        for _ in 0..<3 { run.advance() }
        #expect(run.phase == .graded && run.status == "Solution shown" && run.record.suggested == .again)
        #expect(run.board().marks == [sq("e3"): .shown] && run.board().badge == nil && run.note?.tone == .neutral)
    }

    @Test func anotherRightMoveNamesTheBest() throws {
        var item = Self.queen
        (item.solution, item.accept, item.namesBest) = (["d1c1"], ["d1d2"], true)
        var run = try start(item)
        run.play("d1d2")
        #expect(run.phase == .graded && run.accepted?.san == "Qd2" && run.record.suggested == .good)
        #expect(run.gradeNote == "Good enough. The engine's best was Qc1.")
        #expect(run.board().badge == .init(kind: .good, square: sq("d2")))
    }

    @Test func anAlternativeMateEndsALongLine() throws {
        let puzzle = try #require(
            PreparedPuzzle(fen: "6k1/5ppp/8/8/8/8/n4PPP/RR4K1 w - - 0 1", solution: ["a1a2", "g8h8", "b1b8"]))
        #expect(puzzle.matePlies == [2])
        var run = PuzzleRun(puzzle, texts: Self.fork.texts)
        run.play("a1a2")
        run.advance()
        #expect(puzzle.judge("a2a8", at: 2) == .accepted)
        run.play("a2a8")
        #expect(run.phase == .graded && run.wrongCount == 0 && run.ply == 3 && run.board().fen == run.accepted?.fen)
    }

    @Test func eventsInTheWrongPhaseChangeNothing() throws {
        var run = try start(Self.fork)
        let setup = run
        #expect(run.play("b5c7") == false && run == setup)
        run.advance()
        run.play("b5c7")
        let reply = run
        run.play("c7d5")
        run.tryAgain()
        #expect(run == reply)
        run.advance()
        #expect(run.play("a1a8") == false, "not legal")
        #expect(run.phase == .solve && run.wrongCount == 0)
    }

    @Test func atMostTenWrongMovesAreKept() throws {
        var run = try start(Self.queen)
        for i in 0..<12 {
            run.play(i % 2 == 1 ? "a2a3" : "a2a4")
            run.tryAgain()
        }
        #expect(run.wrongCount == 12 && run.wrongMoves.count == 10)
    }

    @Test func triedHidesTheBestMoveUntilTheFirstTry() throws {
        let fresh = try start(Self.rook)
        #expect(!fresh.hasTried)
        var hinted = fresh
        hinted.showHint()
        #expect(!hinted.hasTried, "a hint is not a try")
        var wrong = fresh
        wrong.play("d1d2")
        #expect(wrong.hasTried)
        wrong.tryAgain()
        #expect(wrong.hasTried)
        var right = fresh
        right.play("f1f5")
        #expect(right.hasTried)
        var shown = fresh
        shown.showSolution()
        #expect(shown.hasTried)
    }

    @Test func laterHintsSpeakOfTheBoardThen() throws {
        var item = Self.fork
        item.texts.stepHints = [item.texts.hint, "Look at your knight on c7. What can it see?"]
        func atSecondMove(_ item: Item) throws -> PuzzleRun {
            var run = try start(item)
            run.advance()
            run.play("b5c7")
            run.advance()
            return run
        }
        var run = try atSecondMove(item)
        run.showHint()
        #expect(run.board().ring == sq("c7"))
        #expect(run.note == ExerciseNote(item.texts.stepHints[1], verified: true))
        run.showHint()
        #expect(run.note?.text == "\(item.texts.stepHints[1]) The arrow shows the move.")
        run = try atSecondMove(item)
        run.play("a1b1")
        #expect(run.note == ExerciseNote("Not the move. \(item.texts.stepHints[1])", tone: .bad))
        run = try atSecondMove(Self.fork)
        run.showHint()
        #expect(run.note == ExerciseNote(PuzzleRun.laterHint), "an old item names no piece")
    }

    // MARK: Every puzzle of the repository

    @Test func everyPuzzleFixtureCanBePrepared() throws {
        struct Broken: Error { var id: String }
        func check(_ row: [Any]) throws {
            guard let id = row[0] as? String, let fen = row[1] as? String, let text = row[2] as? String else {
                throw Broken(id: "\(row)")
            }
            let moves = text.split(separator: " ").map(String.init)
            guard let puzzle = PreparedPuzzle(fen: fen, setup: [moves[0]], solution: Array(moves.dropFirst())),
                puzzle.judge(moves[1], at: 0) == .best
            else { throw Broken(id: id) }
        }
        let root = RepoFiles.root.appending(path: "packages/chess-fixtures/puzzles")
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "json" }
        var count = 0
        for file in files {
            guard let object = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any] else {
                continue
            }
            for key in ["with", "without", "p"] {
                for row in object[key] as? [[Any]] ?? [] {
                    try check(row)
                    count += 1
                }
            }
        }
        #expect(files.count > 100 && count > 1000, "\(count) puzzles in \(files.count) files")
        print("prepared \(count) puzzles from \(files.count) files")
    }
}
