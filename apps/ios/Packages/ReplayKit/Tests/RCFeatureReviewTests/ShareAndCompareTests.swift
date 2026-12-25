import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureReview

@MainActor
@Suite("Share")
struct ShareReviewTests {
    private func open(_ ref: String = Refs.loss, scenario: String = "member-default") async throws -> (ShareReviewModel, FixtureData) {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        let model = ShareReviewModel(ref: ref, api: AppServices(data).api)
        await model.load()
        return (model, data)
    }

    @Test("nothing is public before the person makes a link; then it can be changed and turned off")
    func life() async throws {
        let (model, data) = try await open()
        #expect(model.phase == .ready && model.link == .none)
        await model.setShowsUsername(false)
        #expect(!data.transport.requests.contains { $0.contains("/share") })
        #expect(await model.create(from: .reviewMenu))
        #expect(model.live?.url.contains("/r/") == true)
        await model.setShowsUsername(!model.showsUsername)
        #expect(data.transport.requests.contains { $0.hasPrefix("PATCH /api/share/") })
        await model.stop()
        #expect(model.link == .revoked && model.live == nil)
        #expect(data.transport.requests.contains { $0.hasPrefix("DELETE /api/share/") })
    }

    @Test("a game that is not analysed cannot be shared; a stranger's is not found")
    func states() async throws {
        #expect(try await open(Refs.running).0.phase == .notDone)
        #expect(try await open("cm00000000000000000000000").0.phase == .missing)
    }

    @Test("the card hides the name, and a member who did not ask to be shown")
    func card() async throws {
        let (model, _) = try await open()
        let review = try #require(model.review)
        let named = SharePreview(review, showsUsername: true)
        #expect(named.title.hasPrefix("knightowl_88 vs Opponent ("))
        #expect(SharePreview(review, showsUsername: false).title.hasPrefix("A Replay Chess player vs "))
        #expect(named.caption?.hasPrefix("Key moment: ") == true)
        #expect(named.board.arrows.count == 1 && named.board.badges.count == 1)
        #expect(named.meta.contains("–"))
    }

    @Test("words and the picture's address")
    func words() {
        #expect(ShareReviewText.waitLabel(7000) == "2 h")
        #expect(ShareReviewText.waitLabel(61) == "2 min")
        #expect(ShareReviewText.waitLabel(40) == "40 s")
        let request = ShareReviewModel.imageRequest("https://elsewhere.example/r/abc/og?v=3")
        #expect(request?.path == "/r/abc/og")
        #expect(request?.query.map { "\($0.name)=\($0.value)" } == ["v=3", "download=1"])
        #expect(ShareReviewModel.imageRequest("https://elsewhere.example/else") == nil)
    }
}

@MainActor
@Suite("Legend comparison")
struct CompareTests {
    private func open(_ ref: String, tab: LegendCompareTab? = nil) async throws -> (CompareModel, FixtureData) {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let model = CompareModel(ref: ref, tab: tab, ply: nil, services: AppServices(data))
        await model.load()
        return (model, data)
    }

    @Test("opens at the split with both moves on the board")
    func split() async throws {
        let (model, data) = try await open("cmsqtlqeieei16pu8kvr3jkcd")
        let compare = try #require(model.compare)
        #expect(model.phase == .ready && model.isAtSplit)
        #expect(model.board?.arrows.count == 2)
        #expect(model.board?.orientation == .black)
        #expect(model.boardLabel.contains("you played") && model.boardLabel.contains("The grey arrow"))
        #expect(CompareText.chances(compare)?.text == "Win chances after the split: you 71% · Shirov 69%")
        #expect(!data.transport.requests.contains { $0.contains("/compute") })
        model.show(model.position + 1)
        #expect(!model.isAtSplit && model.board?.arrows.isEmpty == true)
    }

    @Test("the tab chooses the line, a move of the table its position")
    func lines() async throws {
        let (model, _) = try await open("cmzwltlt61g31kjd1t89541z3", tab: .legendMoves)
        #expect(model.side == .legend)
        model.show(3, on: .legend)
        #expect(model.boardLabel.contains("Fischer’s line"))
        model.show(9999)
        #expect(model.position == model.last)
        model.tab = .yourMoves
        #expect(model.side == .yours && model.position <= model.last)
        let compare = try #require(model.compare)
        // The other player left the path: there are no chances to compare, and the text does not blame the member.
        #expect(CompareText.chances(compare) == nil)
        #expect(!CompareText.yourMoves(compare).hasPrefix("You left"))
    }

    @Test("practice from the end of your line starts where there is still a move")
    func practice() async throws {
        let (model, _) = try await open("cmdnk5hnq6zxd3ybns8ju1u76", tab: .yourMoves)
        model.show(9999)
        #expect(model.practice == .game(ref: "cmdnk5hnq6zxd3ybns8ju1u76", ply: model.last - 1))
    }

    @Test("a narration moves the board cue by cue")
    func narration() throws {
        let json = """
            {"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","segments":[
            {"narration":"One","startTime":0,"endTime":4,"visuals":[{"type":"highlight","squares":["e4"],"color":"green"},{"type":"showMove","san":"e4","triggerTime":2}]},
            {"narration":"Two","startTime":4,"endTime":8,"visuals":[{"type":"clearVisuals"},{"type":"showMove","san":"e5"},{"type":"annotateSquare","square":"e5","symbol":"!!"}]}]}
            """
        let explanation = try JSONDecoder().decode(BoardExplanation.self, from: Data(json.utf8))
        let first = try #require(NarrationBoard(explanation, segment: 0, time: 1))
        #expect(first.fen == explanation.fen && first.highlights.count == 1)
        #expect(NarrationBoard(explanation, segment: 0, time: 2)?.fen.contains("4P3") == true)
        let second = try #require(NarrationBoard(explanation, segment: 1, time: nil))
        #expect(second.highlights.isEmpty && second.badges.values.first == .brilliant)
        #expect(second.fen.hasPrefix("rnbqkbnr/pppp1ppp/8/4p3/4P3"))
        #expect(NarrationBoard.segment(explanation, at: 4) == 1)
    }
}

@MainActor
@Suite("Practice")
struct PracticeModelTests {
    @Test("opens from a game and from a legend's position")
    func opens() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let services = AppServices(data)
        let model = PracticeModel(.game(ref: Refs.loss, ply: 36), services: services)
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.context?.fromLabel == "From move 19")
        #expect(model.orientation == .white)
        model.isFlipped = true
        #expect(model.orientation == .black)
        let legend = PracticeModel(.position("cmsidv4dxu73xdgg6vvvo0q1z"), services: services)
        await legend.load()
        #expect(legend.phase == .ready && legend.gameRef == nil)
    }

    @Test("a position that is not there, no membership")
    func states() async throws {
        let data = try FixtureData("non-member", speed: 1000)
        await data.started()
        let model = PracticeModel(.game(ref: Refs.loss, ply: 36), services: AppServices(data))
        await model.load()
        switch model.phase {
        case .locked, .missing, .ready: break
        default: Issue.record("\(model.phase)")
        }
    }
}

@MainActor
@Suite("Shared review")
struct SharedReviewTests {
    @Test("opens at the key moment with the sharer below, signed out too")
    func opens() async throws {
        let data = try FixtureData("signed-out", speed: 1000)
        await data.started()
        let model = SharedReviewModel(code: "XYZ2QR72", services: AppServices(data))
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.isAtMoment && model.board?.arrows.count == 1)
        #expect(model.title == "knightowl_88 vs tal_fan_77")
        // The day is written as the device writes days.
        #expect(model.meta.replacing("\u{2060}", with: "").hasPrefix("Rapid 10+0 · 0–1 resigned · ") && model.meta.contains("Dec") && !model.meta.contains("12-24"))
        #expect(model.boardLabel.contains("19.Qd2, marked Miss"))
        model.show(-5)
        #expect(model.ply == -1 && model.board?.arrows.isEmpty == true)
    }

    @Test("half-moves before a position")
    func start() {
        #expect(SharedReviewModel.startPly("8/8/8/8/8/8/8/8 w - - 0 1") == 0)
        #expect(SharedReviewModel.startPly("8/8/8/8/8/8/8/8 b - - 0 12") == 23)
    }
}
