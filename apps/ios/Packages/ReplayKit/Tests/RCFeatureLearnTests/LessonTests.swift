import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureLearn

@MainActor
@Suite("Lessons")
struct LessonTests {
    private static let slug = "morphy-opera-game"

    private let finished = FinishedLessons()

    private func start(_ scenario: String = "member-default") async throws -> (LessonModel, AppServices, FixtureData) {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        let services = AppServices(data)
        let model = LessonModel(slug: Self.slug, source: .legend, services: services, finished: finished)
        await model.load()
        return (model, services, data)
    }

    /// Finds every move at the first try.
    private func playToTheEnd(_ model: LessonModel) {
        for _ in 0..<200 {
            guard let player = model.player, player.phase != .done else { return }
            if player.isGuessing, let uci = player.script.step(player.ply + 1)?.uci { model.play(uci) } else { model.next() }
        }
    }

    @Test("goes on where the member stopped")
    func resumes() async throws {
        let (model, services, _) = try await start()
        let player = try #require(model.player)
        // The last run ended after 25.; the next move to find is 31.
        #expect(player.ply == 30)
        #expect(player.isGuessing)
        #expect(player.results == [25: .firstTry])
        #expect(services.writes.pending.isEmpty)
    }

    @Test("opening a lesson is not a start")
    func untouched() async throws {
        let (model, services, _) = try await start()
        model.leave()
        model.stop()
        await Task.yield()
        #expect(services.writes.pending.isEmpty)
        #expect(services.files.read(LessonMemory.self, LessonMemory.file(Self.slug), of: try #require(services.session.me?.user.ref)) == nil)
    }

    @Test("a wrong move, a hint and the end")
    func plays() async throws {
        let (model, _, _) = try await start()
        model.play("b3b7")
        #expect(model.player?.text.hasPrefix("Not Morphy's move: Qb7.") == true)
        #expect(model.player?.ply == 30)
        model.showHint()
        #expect(model.player?.canHint == false)
        #expect(model.player?.board.ring != nil)
        playToTheEnd(model)
        #expect(model.player?.results[31] == .hint)
        #expect(model.player?.results[33] == .firstTry)
        #expect(model.player?.stars == 2)
        let finish = try #require(await model.end())
        #expect(finish.stars == 2)
        #expect(finish.saved != nil)
        #expect(finished.last == finish)
        #expect(finished.finish(Self.slug, of: finish.person) == finish)
        #expect(finished.finish(Self.slug, of: "somebody-else") == nil)
        #expect(finished.finish("another-lesson", of: finish.person) == nil)
    }

    @Test("a lesson finished without a connection is saved later")
    func offline() async throws {
        let (model, services, data) = try await start()
        data.transport.setOffline(true)
        playToTheEnd(model)
        let finish = try #require(await model.end())
        #expect(finish.isWaiting)
        #expect(!services.writes.pending.isEmpty)
        // Back in the lesson before that: a new run, not the old progress.
        let again = LessonModel(slug: Self.slug, source: nil, services: services)
        await again.load()
        #expect(again.player?.ply == again.player?.script.startPly)
        data.transport.setOffline(false)
        await services.writes.flush()
        #expect(services.writes.pending.isEmpty)
        // The last page shows the next lesson now, also when the answer came before it opened.
        await eventually { finished.last?.saved != nil }
    }

    @Test("what becomes of a run that waited on the device")
    func answers() async {
        let (results, server) = AsyncStream.makeStream(of: QueuedWriteResult.self)
        let store = FinishedLessons()
        store.add(LessonFinish(person: "p", slug: "a", results: [:], writeID: "1"))
        let waiting = Task { await store.follow(results, "1") }
        server.yield(.refused(id: "0", APIError(code: .notFound, status: 404)))
        server.yield(.refused(id: "1", APIError(code: .notFound, status: 404)))
        await waiting.value
        #expect(store.last?.isRefused == true && store.last?.isWaiting == false)
        // Another run was finished meanwhile: the old one is over.
        let (more, second) = AsyncStream.makeStream(of: QueuedWriteResult.self)
        let old = Task { await store.follow(more, "1") }
        store.add(LessonFinish(person: "p", slug: "a", results: [:], writeID: "2"))
        second.yield(.sent(id: "1", data: .null))
        await old.value
        #expect(store.last?.isWaiting == true)
    }

    @Test("hints that were used stay used")
    func remembersHints() async throws {
        let (model, services, _) = try await start()
        model.showHint()
        model.leave()
        await services.writes.flush()
        let again = LessonModel(slug: Self.slug, source: .legend, services: services)
        await again.load()
        #expect(again.player?.hinted == [31])
        #expect(again.player?.canHint == false)
    }

    @Test("the memory of this device counts only while it is needed")
    func progress() throws {
        var memory = LessonMemory(contentVersion: 2)
        memory.hinted = [31]
        memory.lastPly = 27
        let run: LessonRun = try decoded(
            """
            {"status":"in_progress","lastPly":25,"contentVersion":1,"bestStars":0,"lastStars":0,"attempts":1,
            "checkpoints":{"25":"first_try","x":"hint","31":"of_the_future"}}
            """)
        let known = LessonModel.progress(run, memory: memory, isWaiting: false)
        #expect(known?.lastPly == 25)
        #expect(known?.results == [25: .firstTry])
        // Another version of the lesson: its hints do not count.
        #expect(known?.hinted == [])
        #expect(LessonModel.progress(run, memory: memory, isWaiting: true)?.lastPly == 27)
        #expect(LessonModel.progress(nil, memory: memory, isWaiting: false) == nil)
    }

    @Test("a non-member hears why, and a lesson that is gone says so")
    func refused() async throws {
        let api = StubAPI()
        let model = LessonModel(slug: "x", source: nil, services: AppServices(api: api))
        api.answer = { _ in
            .init(json: "null", error: APIError(code: .subscriptionRequired, status: 402, details: ["reason": "expired"]))
        }
        await model.load()
        #expect(model.error?.paywallReason == .expired)
        api.answer = { _ in .init(json: "null", error: APIError(code: .notFound, status: 404)) }
        await model.load()
        #expect(model.error?.code == .notFound)
    }

    @Test("events have the server's words")
    func events() async throws {
        let (model, _, _) = try await start()
        model.play("b3b7")
        playToTheEnd(model)
        let events = try #require(model.player).events.map(LessonEvent.init)
        #expect(events.first == .start(seq: 1, resume: true, contentVersion: 1))
        #expect(events.contains { if case .checkpoint(_, ply: 31, result: .afterWrong) = $0 { true } else { false } })
        #expect(events.contains { if case .checkpoint(_, ply: 33, result: .firstTry) = $0 { true } else { false } })
        guard case .complete(let seq, let hints, let shown, let firstTry, _) = events.last else {
            Issue.record("the last event is \(String(describing: events.last))")
            return
        }
        #expect((seq, hints, shown, firstTry) == (events.count, 0, 0, 2))
    }

    @Test("the words around the player")
    func words() async throws {
        let (model, _, _) = try await start()
        let lesson = try #require(model.lesson)
        let player = try #require(model.player)
        #expect(LessonWords.bar(lesson, player.challenge) == "Opera Game · 2 / 3")
        #expect(LessonWords.game(lesson) == "Morphy · Paris 1858")
        #expect(LessonWords.ending(lesson) == "17.Rd8# · 1–0")
        #expect(LessonWords.finalBoard(lesson) == "Final position: Rd8 is checkmate.")
    }

    @Test("the last page")
    func complete() async throws {
        let (model, _, _) = try await start()
        let lesson = try #require(model.lesson)
        let saved: LessonSaved = try decoded(
            """
            {"status":"completed","lastPly":null,"stars":2,"bestStars":3,"attempts":2,"milestone":"first_lesson",
            "next":{"slug":"a","title":"The Evergreen Game","legendShort":"Anderssen"},"planDone":0}
            """)
        let view = LessonCompleteView(lesson: lesson, results: [25: .firstTry, 31: .hint, 33: .firstTry], stars: 2, saved: saved, best: 0)
        #expect(view.sentence.hasPrefix("You found 2 of Morphy’s 3 moves on the first try"))
        #expect(view.bestLine == "Best: 3 stars")
        #expect(view.milestone != nil)
        #expect(!view.isLast)
        let later = LessonCompleteView(lesson: lesson, results: [:], stars: 2, saved: nil, best: 2)
        #expect(later.sentence == "You finished the lesson with 2 of 3 stars.")
        #expect(later.bestLine == nil)
        #expect(!later.isLast)
    }
}
