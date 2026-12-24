import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureLearn

@MainActor
@Suite("Legends and positions")
struct CatalogueTests {
    @Test("legends: search, eras and words")
    func legends() async throws {
        let services = try await AppServices.loadedFixtures("signed-out")
        let model = LegendsModel()
        await model.list.load(.legends(), from: services.api)
        #expect(model.legends.count == 12)
        #expect(model.shown.count == 12)
        #expect(model.eras == [.romantic, .classical, .soviet, .modern])
        model.query = "tal"
        #expect(model.shown.map(\.slug) == ["mikhail-tal"])
        model.era = .romantic
        #expect(model.shown.isEmpty)
        #expect(model.noMatchTitle == "No legend matches “tal”")
        #expect(model.count(for: nil) == 1)
        model.query = ""
        #expect(!model.shown.isEmpty)
        #expect(model.shown.allSatisfy { $0.eraKey == .romantic })
        model.clear()
        #expect(!model.isFiltered)
        let morphy = try #require(model.legends.first { $0.slug == "paul-morphy" })
        #expect(LearnText.legendMeta(morphy).hasPrefix("1837–1884 · Romantic"))
        #expect(LearnText.legendCounts(morphy).contains("position"))
    }

    @Test("a refresh that fails leaves the list and says so")
    func offline() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let list = Loader<[LegendCard]>()
        await list.load(.legends(), from: data.layer.api)
        #expect(list.value?.count == 12)
        data.transport.setOffline(true)
        await list.load(.legends(), from: data.layer.api, reload: true)
        #expect(list.value?.count == 12)
        #expect(list.isOffline)
        // Another visit starts with the copy on the device.
        let again = Loader<[LegendCard]>()
        await again.load(.legends(), from: data.layer.api, reload: true)
        #expect(again.value?.count == 12)
        let never = Loader<LegendPage>()
        await never.load(.legend("mikhail-tal"), from: data.layer.api)
        #expect(never.value == nil)
        #expect(never.isOffline)
    }

    @Test("a living legend is not named on a button")
    func living() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        #expect(LegendView.playLabel(short: "Morphy", living: false, visitor: .member) == "Play as Morphy")
        #expect(LegendView.playLabel(short: "Kasparov", living: true, visitor: .member) == "Play This Position")
        let kasparov = PositionView(position: try await services.api.value(.position("kasparov-topalov-1999")))
        #expect(kasparov.playLabel(.member) == "Play This Position")
        #expect(kasparov.seat(.white) == "as Kasparov · White")
        #expect(kasparov.seat(.black) == "as Topalov · Black")
        #expect(kasparov.blurb.hasSuffix("You play White from here."))
        #expect(kasparov.eyebrow == "Wijk aan Zee · 1999")
        let opera = PositionView(position: try await services.api.value(.position("opera-game")))
        #expect(opera.playLabel(.member) == "Play vs Bot")
        #expect(opera.hero?.slug == "paul-morphy")
    }

    @Test("rounds", arguments: [("4", "Round 4"), ("Round 4", "Round 4"), ("Final", "Final"), ("", "")])
    func rounds(_ wire: String, _ text: String) { #expect(PositionView.round(wire) == text) }

    @Test("lesson progress of a legend")
    func progress() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let page = try await services.api.value(.legend("paul-morphy"))
        let all = try await services.api.value(.lessonProgress(legend: "paul-morphy"))
        let row = try #require(LegendView.progress(all, legend: "paul-morphy"))
        #expect(LegendView.lessonsLabel(short: "Morphy", progress: row) == "Lessons with Morphy · \(row.done) of \(row.total)")
        #expect(LegendView.lessonsLabel(short: "Morphy", progress: nil) == "Lessons with Morphy")
        #expect(LegendView.lesson(page, progress: nil) == page.lessons.first?.slug)
        #expect(LegendView.progress(all, legend: "mikhail-tal") == nil)
    }

    @Test("positions: the choice and the themes")
    func positions() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let now = services.clock.now
        let model = PositionsModel()
        await model.list.load(.positions(.legendPractice, limit: 50), from: services.api)
        let all = model.shown(at: now)
        #expect(all.count == 5)
        #expect(model.selected(at: now)?.slug == all.first?.slug)
        #expect(model.chips(at: now).map(\.key) == ["attack", "sacrifice", "endgame"])
        model.choose("topalov-shirov-1998")
        #expect(model.selected(at: now)?.slug == "topalov-shirov-1998")
        model.toggle("attack")
        #expect(model.shown(at: now).allSatisfy { $0.themes.contains("attack") })
        // The choice left the list, so the first one stands on the board.
        #expect(model.selected(at: now)?.slug == model.shown(at: now).first?.slug)
        model.toggle("endgame")
        #expect(model.shown(at: now).count == 3)
        model.clearThemes()
        #expect(model.selected(at: now)?.slug == "topalov-shirov-1998")
        #expect(LearnText.positionRow(all[0]) == "Paris Opera, 1858 · White to move")
    }

    @Test("a position that comes later is not shown, and the hint is")
    func later() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        var cards = try await services.api.value(.positions(.legendPractice))
        cards[1].availableFrom = Date(timeIntervalSince1970: 4_102_444_800)
        cards[2].availableFrom = Date(timeIntervalSince1970: 0)
        let json = String(decoding: try JSONEncoder().encode(JSONValue(encoding: cards)), as: UTF8.self)
        let api = StubAPI()
        api.answer = { _ in .init(json: json, meta: #"{"nextCursor":null,"themes":[],"hint":"Tal positions arrive in January"}"#) }
        let model = PositionsModel()
        await model.list.load(.positions(.legendPractice), from: api)
        #expect(model.list.error == nil)
        #expect(model.hint == "Tal positions arrive in January")
        #expect(model.shown(at: services.clock.now).map(\.slug) == cards.map(\.slug).enumerated().filter { $0.offset != 1 }.map(\.element))
    }

    @Test("the guide: eras, names and the way in")
    func guide() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let legends = try await services.api.value(.legends())
        let eras = LegendsGuide.eras(legends)
        #expect(eras.map(\.key) == [.romantic, .classical, .soviet, .modern])
        #expect(eras[0].names.contains("Morphy"))
        #expect(LegendsGuide.eras([]).allSatisfy { $0.names.isEmpty })
        #expect(LegendsGuide.heading(5) == "Start with these five games")
        #expect(LegendsGuide.heading(1) == "Start with this game")
        let path = try await services.api.value(.lessons()).path
        let opera = try #require(path.first { $0.slug == "morphy-opera-game" })
        #expect(LegendsGuide.start(opera) == "Start with the Opera Game")
        #expect(LegendsGuide.row(opera) == "Morphy · The Opera Game, 1858")
    }
}
