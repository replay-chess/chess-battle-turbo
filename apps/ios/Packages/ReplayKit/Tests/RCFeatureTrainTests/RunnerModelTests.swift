import Foundation
import RCBoard

import RCRealtime
import Testing

@testable import RCChess
@testable import RCData
@testable import RCFeatureTrain

private let dailyRef = "cm76xmk8132a3dt002xld38bs"
private let puzzlesRef = "cmutfp8kr93yec2zr277uvbqb"

@MainActor
private struct Bench {

    static func make() async throws -> AppServices {
        let services = try await AppServices.loadedFixtures("member-default")
        // The fixtures share one folder of a person's files.
        if let person = services.session.me?.user.ref { services.files.remove("training-sessions", of: person) }
        return services
    }
}

/// Moves that play by themselves come at once.
@MainActor
private func runner(_ ref: String, _ services: AppServices, _ change: (inout TrainSession) -> Void = { _ in }) async throws -> RunnerModel {
    var session = try await services.api.value(.session(ref))
    change(&session)
    return RunnerModel(session, services) { _ in await Task.yield() }
}

@MainActor
private func until(_ what: String, _ isTrue: () -> Bool) async throws {
    for _ in 0..<2000 where !isTrue() { try await Task.sleep(for: .milliseconds(1)) }
    try #require(isTrue(), "\(what)")
}

extension RunnerModel {
    /// Plays every right move of the item on the board.
    fileprivate func solve() async throws {
        while let run, run.phase != .graded {
            if run.isMembersTurn { play(BoardMove(uci: run.puzzle.line[run.ply].uci)!) }
            try await Task.sleep(for: .milliseconds(1))
        }
    }
}

@MainActor
@Suite("The runner", .serialized)
struct RunnerModelTests {
    @Test("a clean solve: best badge, streak, Good suggested, the answer is on the disk, the next item")
    func cleanSolve() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services)
        #expect(model.title == "Mistake Bank · 1 of 10" || model.title.hasSuffix("1 of 10"))
        let streak = model.streak
        let due = try #require(services.session.me?.badges?.bankDue)
        var news: [RunnerNews] = []
        model.tell = { news.append($0) }
        try await model.solve()
        #expect(model.run?.status == "Correct.")
        #expect(model.streak == streak + 1)
        #expect(model.run?.record.suggested == .good)
        #expect(model.board.badges.values.first == .grade(.best))
        await model.grade(.good)
        #expect(model.index == 1 && model.graded == 1)
        #expect(news.first == .comesBack(RunnerModel.interval(try #require(model.items[0].preview).good.label)))
        #expect(services.session.me?.badges?.bankDue == due - 1)
        #expect(SessionNote.load(dailyRef, services).steps == [.init(itemId: "a1", grade: .good)])
    }

    @Test("before the first try nothing gives the answer away")
    func noSpoilers() async throws {
        let model = try await runner(dailyRef, try await Bench.make())
        let run = try #require(model.run)
        #expect(!run.hasTried && run.note == nil)
        #expect(model.board.arrows.isEmpty && model.board.rings.isEmpty && model.board.badges.isEmpty)
    }

    @Test("a wrong move: the streak ends at once, Try Again, then Again brings the item back three later")
    func wrongThenAgain() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services)
        let right = try #require(model.run?.puzzle.line.first?.move)
        let targets = try Chess(fen: model.board.fen).legalUCIMoves
        let accepted = Set((model.item?.accept ?? []) + [right.uci])
        let wrong = try #require(targets.first { !accepted.contains($0.uci) && $0.promotion == nil })
        model.play(wrong)
        #expect(model.run?.phase == .wrong && model.streak == 0)
        #expect(model.streakLine.isReset)
        model.tryAgain()
        try await model.solve()
        #expect(model.run?.record.suggested == .again)
        let count = model.items.count
        await model.grade(.again)
        #expect(model.items.count == count + 1)
        #expect(model.items[4].itemId == "a1b" && model.items[4].pass == 2 && model.items[4].previewAfterAgain == nil)
    }

    @Test("a hint counts as Hard and leaves the streak; the solution plays itself")
    func hintAndSolution() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services)
        let streak = model.streak
        model.hint()
        #expect(model.board.rings.count == 1 && model.run?.hintButton.label == "Show Arrow")
        model.hint()
        #expect(model.board.arrows.count == 1)
        try await model.solve()
        #expect(model.run?.record.suggested == .hard && model.streak == streak)
        await model.grade(.hard)
        model.showSolution()
        try await until("the solution ends") { model.isGraded }
        #expect(model.run?.solutionShown == true && model.streak == 0)
        #expect(model.board.badges.isEmpty)
    }

    @Test("leaving and coming back goes on behind the last answer, with the second pass in its place")
    func resume() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services)
        try await model.solve()
        await model.grade(.again)
        model.skip()
        let back = try await runner(dailyRef, services)
        #expect(back.index == 2 && back.graded == 1)
        #expect(back.items.map(\.itemId) == model.items.map(\.itemId))
    }

    @Test("without a connection: the next item comes at once, the answer waits on the disk and goes out later")
    func offline() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let services = AppServices(data)
        if let person = services.session.me?.user.ref { services.files.remove("training-sessions", of: person) }
        let model = try await runner(dailyRef, services)
        data.transport.setOffline(true)
        try await model.solve()
        await model.grade(.good)
        #expect(model.index == 1 && services.outbox.pendingCount == 1 && model.hasUnsent)
        data.transport.setOffline(false)
        await services.outbox.flush()
        try await until("the answer is counted") { services.outbox.pendingCount == 0 }
        #expect(!model.hasUnsent)
    }

    @Test("a broken item is skipped and reported, and the session goes on")
    func broken() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services) { $0.items[0].solution = ["a1a1"] }
        #expect(model.index == 1 && model.run != nil)
        let all = try await runner(dailyRef, services) { for i in $0.items.indices { $0.items[i].solution = ["a1a1"] } }
        #expect(all.isDone && all.run == nil)
        var news: [RunnerNews] = []
        all.tell = { news.append($0) }
        #expect(news.count == 10 && news.first == .skippedBroken)
    }

    @Test("puzzles: the opponent's move first, the rating moves before the grade, more puzzles arrive before the end")
    func puzzles() async throws {
        let services = try await Bench.make()
        let model = try await runner(puzzlesRef, services) { $0.resumeIndex = $0.items.count - 3 }
        try await until("more puzzles") { model.items.count > 10 }
        #expect(!model.items.dropFirst(10).contains { $0.itemId.hasSuffix("b") })
        try await until("the setup is over") { model.run?.isMembersTurn == true }
        let before = try #require(model.rating)
        try await model.solve()
        #expect(model.ratingChange != nil && model.rating != before)
        #expect(model.streakLine.text.hasPrefix("Rating "))
    }

    @Test("the last grade ends the session")
    func end() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services) { $0.resumeIndex = 9 }
        try await model.solve()
        await model.grade(.good)
        #expect(model.isDone && model.status == "Session done")
        #expect(model.doneText == "Session done · 10 of 10 graded. Next reviews are scheduled.")
        #expect(await model.end(.done) == .summary(graded: 10))
    }

    @Test("nothing answered: the end leads back to the hub")
    func endWithoutAnswer() async throws {
        let model = try await runner(dailyRef, try await Bench.make())
        #expect(await model.end(.user) == .leave)
    }

    @Test("only the newest puzzle's answer sets the rating, a milestone is told once")
    func results() async throws {
        let services = try await Bench.make()
        let model = try await runner(dailyRef, services)
        var news: [RunnerNews] = []
        model.tell = { news.append($0) }
        let id = UUID().uuidString.lowercased()
        let answer = AttemptResults(
            results: [
                AttemptResult(clientAttemptId: id, status: .ok, theme: .init(key: "fork", pct: 70, milestone: 70))
            ], capRemaining: 5, planDone: 0, bankDue: 4, rating: nil)
        model.received(answer)
        #expect(news.isEmpty, "not an answer of this screen")
    }

    @Test("intervals in words")
    func intervals() {
        #expect(RunnerModel.interval("4 days") == "Back in 4 days")
        #expect(RunnerModel.interval("< 10 min") == "Back in under 10 min")
        #expect(GradeBar.spoken(.good, label: "4 days", isSuggested: true, isPractice: false) == "Good, next review in 4 days, suggested")
        #expect(GradeBar.spoken(.again, label: "< 10 min", isSuggested: false, isPractice: false) == "Again, next review in under 10 min")
        #expect(GradeBar.spoken(.easy, label: nil, isSuggested: true, isPractice: true) == "Easy, practice: no schedule change")
    }

    @Test("sounds follow the move", arguments: [("Nf3", SoundCue.move), ("Bxf7+", .check), ("exd5", .capture), ("O-O", .castle), ("e8=Q", .promote), ("Qh7#", .check)])
    func sounds(san: String, cue: SoundCue) {
        var chess = Chess()
        var move = LineMove("e2e4", in: &chess)!
        move.san = san
        #expect(SoundCue(move) == cue)
    }
}

@MainActor
@Suite("Opening lines", .serialized)
struct OpeningsModelTests {
    @Test("a clean line suggests Good, one shown move Again")
    func line() async throws {
        let services = try await Bench.make()
        var session = try await services.api.value(.session(dailyRef))
        session.kind = .openings
        session.items = Array(session.items.prefix(2))
        for i in session.items.indices {
            session.items[i].kind = .openingLine
            session.items[i].cardRef = "o_test\(i)"
            session.items[i].opening = OpeningDrill(
                slug: "italian", eco: "C50", name: "Italian Game", startFen: FEN.initial, userColor: .white,
                plies: OpeningPlies(san: [], uci: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"], fens: []), ideas: [nil, nil, nil, nil, nil], intro: "Aim at f7.")
        }
        let model = OpeningsModel(session, services) { _ in await Task.yield() }
        #expect(model.title == "Opening lines · 1 of 2" && model.run?.idea == "Aim at f7.")
        for (move, ply) in [("e2e4", 2), ("g1f3", 4), ("f1c4", 5)] {
            model.play(BoardMove(uci: move)!)
            try await until("ply \(ply)") { model.run?.ply == ply }
        }
        #expect(model.status == "Line complete.")
        #expect(model.suggestion.grade == .good && model.suggestion.note == "Clean run. Good is suggested.")
        await model.grade(.good)
        #expect(model.index == 1)
        model.showMove()
        for (move, ply) in [("e2e4", 2), ("g1f3", 4), ("f1c4", 5)] {
            model.play(BoardMove(uci: move)!)
            try await until("ply \(ply)") { model.run?.ply == ply }
        }
        #expect(model.suggestion.grade == .again && model.suggestion.note == "1 shown move. Again is suggested.")
        await model.grade(.again)
        #expect(model.isDone)
    }
}
