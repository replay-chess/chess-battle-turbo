import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureLearn

@MainActor
@Suite("Openings")
struct OpeningTests {
    @Test("the list: browsing, a family and a search")
    func list() async throws {
        let services = try await AppServices.loadedFixtures("signed-out")
        let model = OpeningsModel()
        await model.load(model.key(version: nil), from: services.api)
        #expect(!model.rows.isEmpty)
        #expect(model.status.text?.hasSuffix("openings") == true)
        model.family = .c
        await model.load(model.key(version: nil), from: services.api)
        #expect(model.rows.allSatisfy { $0.eco.hasPrefix("C") })
        model.family = nil
        model.query = "italian"
        await model.load(model.key(version: nil), from: services.api)
        #expect(!model.rows.isEmpty)
        #expect(model.status.text?.contains("match") == true)
        #expect(!model.hasMore)
        model.query = "x"
        #expect(model.search == nil)
    }

    private nonisolated static func rows(_ range: Range<Int>) -> String {
        let rows = range.map { n in
            """
            {"slug":"o-\(n)","eco":"C50","name":"N","line":"1.e4","placement":"8/8/8/8/8/8/8/8","sideToMove":"w"}
            """
        }
        return "[\(rows.joined(separator: ","))]"
    }

    @Test("the next page comes once, and a failure can be tried again")
    func pages() async {
        let api = StubAPI()
        api.answer = { path in
            path.contains("cursor=c1")
                ? .init(json: Self.rows(1..<4), meta: #"{"nextCursor":null}"#)
                : .init(json: Self.rows(0..<2), meta: #"{"nextCursor":"c1","total":3149}"#)
        }
        let model = OpeningsModel()
        await model.load(model.key(version: nil), from: api)
        #expect(model.status.text == "3,149 openings")
        #expect(model.hasMore)
        await model.loadMore(from: api)
        #expect(model.rows.map(\.slug) == ["o-0", "o-1", "o-2", "o-3"])
        #expect(!model.hasMore)
        let asked = api.asked.count
        await model.loadMore(from: api)
        #expect(api.asked.count == asked)

        let failing = OpeningsModel()
        api.answer = { path in
            path.contains("cursor")
                ? .init(json: "null", error: APIError(code: .internal, status: 500))
                : .init(json: Self.rows(0..<2), meta: #"{"nextCursor":"c1","total":4}"#)
        }
        await failing.load(failing.key(version: nil), from: api)
        await failing.loadMore(from: api)
        #expect(failing.couldNotLoadMore)
        #expect(failing.rows.count == 2)
    }

    @Test("a search: nothing found, too many, and no answer")
    func searches() async {
        let api = StubAPI()
        let model = OpeningsModel()
        model.query = "zzz"
        api.answer = { _ in .init(json: "[]") }
        await model.load(model.key(version: nil), from: api)
        #expect(model.status == .noMatch("zzz"))
        model.query = "game"
        api.answer = { _ in .init(json: Self.rows(0..<48)) }
        await model.load(model.key(version: nil), from: api)
        #expect(model.status.text == "Showing the 48 best matches. Refine your search.")
        model.query = "gamb"
        api.answer = { _ in .init(json: "null", error: APIError(code: .rateLimited, status: 429, retryAfter: .seconds(7))) }
        await model.load(model.key(version: nil), from: api)
        #expect(model.status.text == "Couldn’t search the openings. Try again in 7 s.")
        #expect(model.rows.count == 48)
        // The same words ask again.
        api.answer = { _ in .init(json: Self.rows(0..<1)) }
        await model.load(model.key(version: nil), from: api)
        #expect(model.status.text == "1 match")
    }

    @Test("a search that is taken back leaves the list as it was")
    func takenBack() async {
        let api = StubAPI()
        api.answer = { _ in .init(json: Self.rows(0..<4), meta: #"{"total":4}"#) }
        let model = OpeningsModel()
        await model.load(model.key(version: nil), from: api)
        model.query = "ital"
        let search = Task { await model.load(model.key(version: nil), from: api) }
        await eventually { model.status == .searching }
        search.cancel()
        await search.value
        model.query = ""
        await model.load(model.key(version: nil), from: api)
        #expect(model.status == .browsing(total: 4))
        #expect(!model.isLoading)
        #expect(api.asked.count == 1)
    }

    @Test("a late answer does not replace a newer one")
    func late() async {
        let api = StubAPI()
        api.answer = { $0.contains("family=c") ? .init(json: Self.rows(0..<9)) : .init(json: Self.rows(0..<1)) }
        api.wait = { if $0.contains("family=c") { try? await Task.sleep(for: .milliseconds(200)) } }
        let model = OpeningsModel()
        model.family = .c
        let slow = Task { await model.load(model.key(version: nil), from: api, reload: true) }
        await eventually { api.asked.count == 1 }
        model.family = .a
        await model.load(model.key(version: nil), from: api)
        await slow.value
        #expect(model.rows.count == 1)
        #expect(!model.isLoading)
    }

    @Test("the pages start anew when the catalogue has changed")
    func staleCursor() async {
        let api = StubAPI()
        api.answer = { _ in .init(json: Self.rows(0..<2), meta: #"{"nextCursor":"old","total":5}"#) }
        let model = OpeningsModel()
        await model.load(model.key(version: nil), from: api)
        api.answer = { path in
            path.contains("cursor")
                ? .init(json: "null", error: APIError(code: .validationFailed, status: 400, fields: ["cursor": "cursor_stale"]))
                : .init(json: Self.rows(10..<13), meta: #"{"nextCursor":"new","total":6}"#)
        }
        await model.loadMore(from: api)
        #expect(model.rows.map(\.slug) == ["o-10", "o-11", "o-12"])
        #expect(model.hasMore && !model.couldNotLoadMore)
        #expect(model.status.text == "6 openings")
    }

    @Test("the first page does not come")
    func failure() async {
        let api = StubAPI()
        api.answer = { _ in .init(json: "null", error: APIError(code: .internal, status: 500)) }
        let model = OpeningsModel()
        await model.load(model.key(version: nil), from: api)
        #expect(model.error != nil)
        api.answer = { _ in .init(json: Self.rows(0..<2), meta: #"{"total":2}"#) }
        await model.load(model.key(version: nil), from: api)
        #expect(model.error == nil)
        #expect(model.rows.count == 2)
    }

    @Test("stepping through a line")
    func stepper() async throws {
        let services = try await AppServices.loadedFixtures("signed-out")
        var stepper = OpeningStepper(try await services.api.value(.opening("italian-game")))
        #expect(stepper.label == "Move 0 of \(stepper.count)")
        #expect(stepper.idea.hasPrefix("Open Games & French Defense: beginning with 1.e4"))
        #expect(!stepper.canGoBack)
        stepper.go(to: 1)
        #expect(stepper.san == "e4")
        #expect(stepper.board(orientation: .black).lastMove?.uci == "e2e4")
        stepper.go(to: 999)
        #expect(stepper.ply == stepper.count)
        #expect(!stepper.canGoForward)
        // Plays from the start again.
        stepper.togglePlay()
        #expect(stepper.isPlaying && stepper.ply == 0)
        for _ in 0..<stepper.count { stepper.tick() }
        #expect(!stepper.isPlaying && stepper.ply == stepper.count)
        stepper.togglePlay()
        stepper.go(to: 2)
        #expect(!stepper.isPlaying)
        stepper.tick()
        #expect(stepper.ply == 2)
        // A new text of the same line, then another line.
        var opening = stepper.opening
        opening.prose = ["New."]
        stepper.update(opening)
        #expect(stepper.ply == 2 && stepper.opening.prose == ["New."])
        opening.plies.san.removeLast()
        stepper.update(opening)
        #expect(stepper.ply == 0)
    }
}

@MainActor
@Suite("Opening drill")
struct DrillTests {
    private func playThrough(_ model: DrillModel) {
        while let run = model.run, !run.isComplete {
            if run.isMembersTurn { model.play(run.line.moves[run.ply].move.uci) } else { model.advance() }
        }
    }

    @Test("a member's result is saved")
    func member() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = DrillModel(services)
        model.start(try await services.api.value(.opening("italian-game")))
        #expect(model.title == "Drill the Italian")
        #expect(model.instruction == "Play White’s moves from memory. Black replies by itself. A wrong move slides back.")
        model.play("d2d4")
        #expect(model.words.hasPrefix("d4 is a fine move, but it isn’t the Italian."))
        #expect(model.run?.mistakes == 1)
        model.advance()
        #expect(model.run?.wrong == nil)
        model.showMove()
        #expect(model.run?.showsMove == true)
        playThrough(model)
        #expect(model.closing == "Line complete.")
        await eventually { if case .saved = model.save { true } else { false } }
        #expect(model.closing?.hasPrefix("Line complete. In your review queue") == true)
        model.restart()
        #expect(model.run?.ply == 0 && model.save == nil && model.closing == nil)
    }

    @Test("the server's answer after the copy on the device")
    func refreshed() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = DrillModel(services)
        var opening = try await services.api.value(.opening("italian-game"))
        model.start(opening)
        opening.prose = ["New."]
        model.start(opening)
        #expect(model.number == 1)
        opening.name = "Italian Game: Something"
        model.start(opening)
        #expect(model.number == 2)
        // Under way: nothing is taken from the member.
        model.play("d2d4")
        opening.name = "Italian Game"
        model.start(opening)
        #expect(model.number == 2)
        #expect(model.run?.mistakes == 1)
    }

    @Test("everybody else may drill, and nothing is sent", arguments: ["signed-out", "non-member", "lapsed"])
    func visitors(_ scenario: String) async throws {
        let services = try await AppServices.loadedFixtures(scenario)
        let model = DrillModel(services)
        model.start(try await services.api.value(.opening("italian-game")))
        playThrough(model)
        #expect(model.save == .needsMembership(Visitor(services.session)))
        #expect(model.closing?.contains("trial") == false)
        #expect(services.writes.pending.isEmpty)
    }

    @Test("a member without practice drills and hears nothing about a queue")
    func switchedOff() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        services.session.update { $0.flags["learn-v3"] = false }
        let model = DrillModel(services)
        model.start(try await services.api.value(.opening("italian-game")))
        playThrough(model)
        #expect(model.save == .notKept)
        #expect(model.closing == "Line complete.")
    }

    @Test("without a connection the result waits on the device")
    func offline() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let services = AppServices(data)
        let model = DrillModel(services)
        model.start(try await services.api.value(.opening("italian-game")))
        data.transport.setOffline(true)
        playThrough(model)
        await eventually { model.save == .waiting }
        #expect(model.closing?.contains("Saved on this device") == true)
        #expect(services.writes.pending.count == 1)
        data.transport.setOffline(false)
        await services.writes.flush()
        await eventually { if case .saved = model.save { true } else { false } }
    }

    @Test("a membership that ended is not a missing connection")
    func ended() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let services = AppServices(data)
        let model = DrillModel(services)
        model.start(try await services.api.value(.opening("italian-game")))
        data.transport.setOffline(true)
        playThrough(model)
        services.session.update {
            $0.entitlement.state = .lapsed
            $0.entitlement.member = false
        }
        await eventually { model.save != .saving && model.save != nil }
        #expect(model.save == .needsMembership(.lapsed))
        // It is sent when the person renews.
        #expect(services.writes.pending.count == 1)
    }

    @Test("what the server says about a result")
    func outcomes() {
        #expect(DrillModel.outcome(.refused(id: "a", APIError(code: .notFound, status: 404))) == .notKept)
        #expect(DrillModel.outcome(.refused(id: "a", APIError(code: .validationFailed, status: 400))) == .failed)
    }
}
