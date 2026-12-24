import RCTestSupport
import Testing

@testable import RCChess

/// The Opera Game from move 10 on, with moves to find at 13.Rxd7, 16.Qb8+ and 17.Rd8#.
enum OperaLesson {
    static let narration: [Int: String] = [
        19: "Morphy gives a knight for two pawns to open lines. Development beats material.",
        25: "Correct, because the rook removes a defender: Rxd7, rook takes knight.",
        31: "Correct, because the queen sacrifice drags the knight away from d7: Qb8+!!",
        33: "Correct, because d8 is no longer guarded: Rd8 is mate.",
    ]
    static let prompts: [Int: (String, String)] = [
        25: (
            "Your turn. Black has guarded d7 twice. What did Morphy play?",
            "Count the attackers and defenders of d7. Can you remove one?"
        ),
        31: (
            "Your turn. Only one black piece guards d8. What did Morphy play?",
            "A check that the knight must answer. It is a sacrifice."
        ),
        33: ("Your turn. Finish it the way Morphy did.", "The rook on d1 has a clear path."),
    ]

    static func script() throws -> LessonScript {
        let pgn = SimplePGN(try RepoFiles.text("packages/chess-fixtures/pgn/rules/checkmate-opera.pgn"))
        var chess = Chess()
        var steps: [LessonScript.Step] = []
        var start = ""
        for (index, san) in pgn.sans.enumerated() {
            if index == 18 { start = chess.fen }
            let played = chess.play(san: san)
            let move = try #require(played)
            guard index >= 18 else { continue }
            let ply = index + 1
            steps.append(
                .init(
                    ply: ply, san: move.san, uci: move.uci, fen: chess.fen, narration: narration[ply],
                    checkpoint: prompts[ply].map {
                        .init(
                            prompt: $0.0, hint: $0.1, correctText: narration[ply] ?? "",
                            badge: ply == 31 ? .brilliant : .best, alsoAccept: ply == 25 ? ["b5d7"] : [])
                    }))
        }
        return LessonScript(
            legend: "Morphy", legendSide: .white, startPly: 18, endPly: 33, startFEN: start, steps: steps,
            intro: "Morphy, playing White, has just seen Black push b5.", outro: "Rd8 is mate.", contentVersion: 3)
    }
}

/// packages/chess-training/src/lesson/machine.test.ts
@Suite struct LessonPlayerTests {
    let script: LessonScript
    let t0 = 1_000_000

    init() throws { script = try OperaLesson.script() }

    func start(_ progress: LessonPlayer.Progress? = nil, speed: LessonPlayer.Speed = .normal) -> LessonPlayer {
        LessonPlayer(script, runId: "run-1", at: t0, progress: progress, speed: speed)
    }

    func progress(
        _ ply: Int?, version: Int = 3, isCompleted: Bool = false, results: LessonResults = [:], hinted: Set<Int> = []
    )
        -> LessonPlayer.Progress
    {
        .init(isCompleted: isCompleted, lastPly: ply, contentVersion: version, results: results, hinted: hinted)
    }

    func tick(_ player: inout LessonPlayer, _ times: Int) { for _ in 0..<times { player.tick(at: t0) } }

    /// Played from the start to the first move to find.
    func atFirstGuess() -> LessonPlayer {
        var player = start()
        player.play()
        tick(&player, 7)
        return player
    }

    func answer(_ player: inout LessonPlayer, _ uci: String, at now: Milliseconds = 1_000_000) throws -> Bool {
        player.play(try #require(UCIMove(uci)), at: now)
    }

    @Test func theLessonMatchesTheFixture() throws {
        struct Lesson: Decodable {
            struct Checkpoint: Decodable, Equatable { var ply: Int, san: String, badge: String }
            var startPly: Int, endPly: Int, steps: Int, checkpoints: [Checkpoint]
        }
        let file = "packages/chess-fixtures/learn/opera-game.json"
        let lesson: Lesson = try Fixture.part(of: file, "lesson")
        let ucis: [String] = try Fixture.part(of: file, "ucis")
        #expect(
            try script.startFEN == Fixture.part(of: file, "fenAtPly18")
                && script.fen(at: 33) == Fixture.part(of: file, "finalFen"))
        #expect(
            [lesson.startPly, lesson.endPly, lesson.steps] == [script.startPly, script.endPly, script.steps.count])
        #expect(script.steps.map(\.uci) == Array(ucis[18...]))
        #expect(
            script.checkpoints.map { Lesson.Checkpoint(ply: $0.ply, san: $0.san, badge: $0.checkpoint!.badge.rawValue) }
                == lesson.checkpoints)
    }

    @Test func opening() {
        let player = start()
        #expect(player.ply == 18 && player.phase == .watching && !player.isPlaying && !player.canGoBack)
        #expect(player.text == script.intro && player.primaryLabel == "Play Lesson" && player.fen == script.startFEN)
        #expect(
            player.board.lastMove == nil && player.board.mover == nil
                && player.boardLabel == "Lesson board. Start position")
        #expect(player.challenge.label == "Challenge 1 / 3" && player.starsLine == "3 of 3 stars so far")
        #expect(player.events == [.init(sequence: 1, kind: .start(resume: false, contentVersion: 3))])
    }

    @Test func watching() {
        var player = start()
        player.play()
        #expect(player.primaryLabel == "Pause")
        player.tick(at: t0)
        #expect(
            player.ply == 19 && player.text == OperaLesson.narration[19]
                && player.boardLabel == "Lesson board. After 10.Nxb5")
        #expect(player.board.lastMove == .init(from: sq("c3"), to: sq("b5")) && !player.announcesText)
        player.pause()
        #expect(player.primaryLabel == "Resume" && player.announcesText)
        let paused = player
        player.tick(at: t0)
        #expect(player == paused, "no moves while paused")
    }

    @Test func aMoveToFindStopsTheLesson() {
        var player = atFirstGuess()
        #expect(player.ply == 24 && player.phase == .guessing && !player.isPlaying && !player.canGoForward)
        #expect(player.text == OperaLesson.prompts[25]?.0 && player.board.mover == .white)
        #expect(
            player.primaryLabel == "Play Morphy's Move on the Board" && player.showMoveLabel == "Show Me Morphy's Move")
        #expect(
            player.challenge.parts == [.current, .open, .open] && player.challenge.spokenLabel == "Challenge 1 of 3")
        let before = player
        player.play()
        player.next(at: t0)
        #expect(player == before)
    }

    @Test func wrongMovesCostNothing() throws {
        var player = atFirstGuess()
        let wrong = try answer(&player, "b3b4")
        #expect(
            wrong
                && player.text == "Not Morphy's move: Qb4. Count the attackers and defenders of d7. Can you remove one?"
        )
        #expect(player.board.marks == [sq("b3"): .wrongFrom, sq("b4"): .wrongTo] && player.fen == script.fen(at: 24))
        _ = try answer(&player, "g5f6")
        _ = try answer(&player, "d1d7")
        #expect(
            player.phase == .answered(.found) && player.ply == 25 && player.isPlaying
                && player.results == [25: .afterWrong])
        #expect(
            player.text == OperaLesson.narration[25] && player.badge?.square == sq("d7") && player.badge?.badge == .best
        )
        #expect(player.stars == 3 && player.challenge.parts == [.done, .open, .open])
        #expect(player.challenge.label == "Challenge 1 / 3", "the one just solved")
        #expect(player.events.suffix(2).map(\.kind) == [.checkpoint(ply: 25, .afterWrong), .position(ply: 25)])
        #expect(player.events.map(\.sequence) == Array(1...player.events.count))
        tick(&player, 2)
        #expect(player.ply == 27 && player.challenge.label == "Challenge 2 / 3")
    }

    @Test func impossibleMovesAreIgnored() throws {
        var player = atFirstGuess()
        let before = player
        for uci in ["d1d8", "e8e7"] {
            let played = try answer(&player, uci)
            #expect(!played && player == before, "\(uci)")
        }
        var watching = start()
        let played = try answer(&watching, "c3b5")
        #expect(!played)
    }

    @Test func anotherStrongMove() throws {
        var player = atFirstGuess()
        _ = try answer(&player, "b5d7")
        #expect(player.fen == script.fen(at: 25) && player.results == [25: .firstTry], "Morphy's move is on the board")
        #expect(
            player.text
                == "Also strong. Morphy played Rxd7. Correct, because the rook removes a defender: Rxd7, rook takes knight."
        )
    }

    @Test func hints() throws {
        var player = atFirstGuess()
        player.showHint()
        #expect(player.board.ring == sq("d1") && !player.canHint && player.hinted == [25])
        player.previous()
        #expect(player.phase == .watching && player.ply == 23 && player.board.ring == nil)
        player.next(at: t0)
        player.next(at: t0)
        #expect(player.phase == .guessing && player.board.ring == sq("d1"), "a used hint stays used")
        _ = try answer(&player, "b3b4")
        _ = try answer(&player, "d1d7")
        #expect(player.results == [25: .hint] && player.starsLine == "2 of 3 stars so far" && player.hinted.isEmpty)
        tick(&player, 6)
        #expect(player.ply == 30 && player.phase == .guessing && player.canHint, "the next move has its own hint")
    }

    @Test func showingTheMove() {
        var player = atFirstGuess()
        player.showHint()
        player.showMove(at: t0)
        #expect(player.phase == .answered(.shown) && player.ply == 25 && player.results == [25: .shown])
        #expect(player.isPlaying && player.stars == 2 && player.text == OperaLesson.narration[25])
    }

    @Test func theWholeLesson() throws {
        var player = atFirstGuess()
        _ = try answer(&player, "d1d7")
        tick(&player, 6)
        player.showHint()
        _ = try answer(&player, "b3b8")
        #expect(player.badge?.square == sq("b8") && player.badge?.badge == .brilliant)
        tick(&player, 2)
        #expect(player.ply == 32 && player.phase == .guessing)
        _ = try answer(&player, "d1d8", at: t0 + 95_000)
        #expect(player.phase == .done && player.ply == 33 && !player.isPlaying && player.fractionPlayed == 1)
        #expect(player.results == [25: .firstTry, 31: .hint, 33: .firstTry] && player.text == script.outro)
        #expect(player.starsLine == "Lesson finished · 2 of 3 stars" && player.primaryLabel == "Finish Lesson")
        #expect(player.badge?.square == sq("d8") && player.board.check == sq("e8") && player.challenge.number == 3)
        #expect(player.events.last?.kind == .complete(hints: 1, shown: 0, firstTry: 2, duration: 95_000))

        // Going back and finishing again keeps the first results.
        player.previous()
        #expect(player.phase == .watching && player.ply == 32 && player.starsLine == "2 of 3 stars so far")
        player.next(at: t0)
        player.showMove(at: t0)
        #expect(player.phase == .done && player.results[33] == .firstTry)
        #expect(player.events.count { if case .complete = $0.kind { true } else { false } } == 1)
        #expect(player.events.count { if case .checkpoint = $0.kind { true } else { false } } == 3)
    }

    @Test func aLessonThatEndsWhileWatching() {
        var short = script
        short.endPly = 30
        short.steps = script.steps.filter { $0.ply <= 30 }
        var player = LessonPlayer(short, runId: "r", at: t0)
        player.play()
        tick(&player, 7)
        player.showMove(at: t0)
        tick(&player, 5)
        #expect(player.phase == .done && player.ply == 30)
    }

    @Test func forwardAndBack() {
        var player = start()
        player.previous()
        #expect(player == start())
        player.play()
        player.next(at: t0)
        #expect(player.ply == 19 && !player.isPlaying)
        for _ in 0..<5 { player.next(at: t0) }
        #expect(player.ply == 24 && player.phase == .watching)
        player.next(at: t0)
        #expect(player.ply == 24 && player.phase == .guessing)
        for _ in 0..<9 { player.previous() }
        #expect(player.ply == 18 && !player.canGoBack)
    }

    @Test func goingOnWithAnUnfinishedRun() {
        let second = start(progress(28, results: [25: .firstTry, 31: .hint], hinted: [31, 25, 99]))
        #expect(second.ply == 30 && second.phase == .guessing && second.challenge.label == "Challenge 2 / 3")
        #expect(second.challenge.parts == [.done, .current, .open])
        #expect(second.results == [25: .firstTry] && second.hinted == [31] && !second.canHint)
        #expect(second.events == [.init(sequence: 1, kind: .start(resume: true, contentVersion: 3))])
        for (ply, expected) in [(24, 24), (21, 24), (32, 32), (nil, 18), (5, 18), (33, 18), (40, 18)] as [(Int?, Int)] {
            let player = start(progress(ply))
            #expect(player.ply == expected && player.events[0].kind == .start(resume: true, contentVersion: 3))
        }
        #expect(progress(nil).isResumable(script) && !progress(24, version: 2).isResumable(script))
        #expect(!progress(nil, isCompleted: true).isResumable(script))
        #expect(progress(24, isCompleted: true).isResumable(script), "a replay that was not finished")
        #expect(start(progress(24, version: 2)) == start())
    }

    @Test func speedAndRestart() {
        #expect(LessonPlayer.Speed.allCases.map(\.label) == ["1×", "1.5×", "2×"])
        #expect(LessonPlayer.Speed.allCases.map(\.next) == [.faster, .double, .normal])
        var player = atFirstGuess()
        player.showMove(at: t0)
        player.speed = .faster
        player.restart(runId: "run-2", at: t0 + 5_000)
        #expect(
            player == LessonPlayer(script, runId: "run-2", at: t0 + 5_000, speed: .faster)
                && player.startedAt == t0 + 5_000)
    }

    @Test func eventsToSend() throws {
        var player = start()
        for _ in 0..<5 { player.next(at: t0) }
        #expect(player.batch(after: 0) == [player.events[0], .init(sequence: 6, kind: .position(ply: 23))])
        #expect(player.batch(after: 6).isEmpty)
        for index in 0..<40 { if index % 2 == 0 { player.previous() } else { player.next(at: t0) } }
        #expect(player.batch(after: 0).map(\.sequence) == [1, 20])

        // Results and the end always fit, however long the member clicks.
        for index in 0..<4_000 { if index % 2 == 0 { player.previous() } else { player.next(at: t0) } }
        #expect(player.events.count == 1_950)
        while player.phase != .done {
            if player.isGuessing { player.showMove(at: t0 - 5) } else { player.next(at: t0 - 5) }
        }
        #expect(
            player.events.count == 1_954
                && player.events.last?.kind == .complete(hints: 0, shown: 3, firstTry: 0, duration: 0))

        var long = atFirstGuess()
        while long.phase != .done { if long.isGuessing { long.showMove(at: .max) } else { long.next(at: .max) } }
        #expect(long.events.last?.kind == .complete(hints: 0, shown: 3, firstTry: 0, duration: 14_400_000))
    }

    // MARK: Pace

    /// Runs the lesson like the screen does, with timers that are `late` milliseconds late. Returns the times of the
    /// moves.
    func run(_ player: inout LessonPlayer, _ pace: inout LessonPace, from: Int, until: Int, late: Int = 0) -> [Int] {
        var (now, times) = (from, [Int]())
        while let wait = pace.wait(for: player, at: now), now + wait + late <= until {
            now += wait + late
            pace.ticked(at: now)
            player.tick(at: now)
            times.append(now)
        }
        return times
    }

    @Test func oneMoveEveryTwoSeconds() throws {
        var (player, pace) = (start(), LessonPace())
        #expect(pace.wait(for: player, at: 0) == nil)
        player.play()
        let times = run(&player, &pace, from: 0, until: 60_000)
        #expect(times == Array(stride(from: 2_000, through: 14_000, by: 2_000)) && player.phase == .guessing)
        _ = try answer(&player, "d1d7")
        #expect(pace.wait(for: player, at: 60_000) == 2_000, "a fresh start after the answer")

        var (fast, fastPace) = (start(speed: .double), LessonPace())
        fast.play()
        #expect(run(&fast, &fastPace, from: 0, until: 2_000) == [1_000, 2_000])
        fast.speed = .faster
        #expect(fastPace.wait(for: fast, at: 2_000) == 1_334, "another speed starts again")
        fast.pause()
        #expect(fastPace.wait(for: fast, at: 2_500) == nil)
        fast.play()
        #expect(fastPace.wait(for: fast, at: 9_000) == 1_334)
    }

    @Test func lateTimersDoNotAddUp() {
        var (player, pace) = (start(), LessonPace())
        player.play()
        let times = run(&player, &pace, from: 0, until: 12_030, late: 30)
        #expect(times == [2_030, 4_030, 6_030, 8_030, 10_030, 12_030])
        var (asleep, slow) = (start(), LessonPace())
        asleep.play()
        _ = slow.wait(for: asleep, at: 0)
        slow.ticked(at: 7_000)
        #expect(slow.wait(for: asleep, at: 7_000) == 2_000, "no burst after the background")
    }
}

/// packages/chess-training/src/lesson/{stars,sentence}.test.ts
@Suite struct LessonScoreTests {
    @Test func stars() {
        #expect(LessonScore.stars([:]) == 3)
        #expect(LessonScore.stars([25: .afterWrong, 31: .afterWrong, 33: .afterWrong]) == 3)
        #expect(LessonScore.stars([25: .firstTry, 31: .hint, 33: .firstTry]) == 2)
        #expect(
            LessonScore.stars([25: .shown, 31: .hint]) == 1 && LessonScore.stars([1: .shown, 2: .hint, 3: .hint]) == 1)
        #expect(LessonScore.label(2) == "2 of 3 stars")
    }

    @Test func sentences() throws {
        let script = try OperaLesson.script()
        func sentence(_ first: LessonResult, _ second: LessonResult, _ third: LessonResult) -> String {
            LessonScore.sentence([24: .hint, 25: first, 31: second, 33: third], script: script)
        }
        let found = { (count: Int) in "You found \(count) of Morphy's 3 moves on the first try" }
        #expect(sentence(.firstTry, .hint, .firstTry) == found(2) + " and used one hint on 16.Qb8+.")
        #expect(sentence(.firstTry, .firstTry, .firstTry) == found(3) + ".")
        #expect(sentence(.hint, .hint, .firstTry) == found(1) + " and used 2 hints.")
        #expect(sentence(.firstTry, .shown, .firstTry) == found(2) + "; the coach showed you 16.Qb8+.")
        #expect(
            sentence(.shown, .hint, .shown)
                == found(0) + " and used one hint on 16.Qb8+; the coach showed you 13.Rxd7 and 17.Rd8#.")
        #expect(
            sentence(.afterWrong, .firstTry, .afterWrong)
                == found(1) + " and 13.Rxd7 and 17.Rd8# after wrong tries. Wrong tries don't cost a star.")
        #expect(
            sentence(.afterWrong, .hint, .firstTry)
                == found(1) + " and 13.Rxd7 after a wrong try, and used one hint on 16.Qb8+. "
                + "Wrong tries don't cost a star.")

        var one = script
        one.legend = "Anderssen"
        one.steps = script.steps.suffix(1)
        #expect(
            LessonScore.sentence([33: .firstTry], script: one) == "You found 1 of Anderssen's 1 move on the first try.")
        one.legend = "Carlos"
        #expect(one.possessive == "Carlos'")
    }

    @Test func words() {
        #expect([[], ["a"], ["a", "b"], ["a", "b", "c"]].map(GameText.list) == ["", "a", "a and b", "a, b and c"])
        #expect([LessonBadge(wire: "great_find"), LessonBadge(wire: "x")].map(\.label) == ["Great find", "Best move"])
    }
}
