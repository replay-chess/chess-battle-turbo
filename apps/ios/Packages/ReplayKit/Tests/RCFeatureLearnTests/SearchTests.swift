import RCData
import Testing

@testable import RCFeatureLearn

@MainActor
@Suite("Search")
struct SearchTests {
    @Test("the popular pages, results, the memory and no connection")
    func states() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        let api = data.layer.api
        let model = SearchModel()
        model.text = " T "
        await model.search(model.query, api: api, signedIn: true)
        #expect(model.state == .idle)
        model.text = "  Morphy  "
        #expect(model.query == "morphy")
        await model.search(model.query, api: api, signedIn: true)
        guard case .results(let answer) = model.state else {
            Issue.record("no results: \(model.state)")
            return
        }
        #expect(answer.hits.contains { $0.type == .legend && $0.ref == "paul-morphy" })
        data.transport.setOffline(true)
        // Remembered.
        model.text = "morphy"
        await model.search(model.query, api: api, signedIn: true)
        #expect(model.state == .results(answer))
        model.text = "sicilian"
        await model.search(model.query, api: api, signedIn: true)
        #expect(model.state == .failed(isOffline: true))
        #expect(!model.isSearching)
    }

    @Test("a guest searches the public pages")
    func guest() async throws {
        let services = try await AppServices.loadedFixtures("signed-out")
        let model = SearchModel()
        await model.search("morphy", api: services.api, signedIn: false)
        guard case .results(let answer) = model.state else {
            Issue.record("no results")
            return
        }
        #expect(!answer.hits.contains { $0.type == .game })
    }

    @Test("an answer for a guest is not shown to a signed-in person")
    func signsIn() async {
        let api = StubAPI()
        api.answer = { $0.hasPrefix("/api/search") ? .init(json: #"{"results":[]}"#) : .init(json: #"{"items":[]}"#) }
        let model = SearchModel()
        await model.search("morphy", api: api, signedIn: false)
        let asked = api.asked.count
        await model.search("morphy", api: api, signedIn: false)
        #expect(api.asked.count == asked)
        await model.search("morphy", api: api, signedIn: true)
        #expect(api.asked.count > asked)
    }

    @Test("nothing matches")
    func nothing() async {
        let api = StubAPI()
        api.answer = { $0.hasPrefix("/api/search") ? .init(json: #"{"results":[]}"#) : .init(json: #"{"items":[]}"#) }
        let model = SearchModel()
        await model.search("zz", api: api, signedIn: false)
        #expect(model.state == .nothing("zz"))
    }

    @Test("prices and the blog stay on the web; everything shown can be opened")
    func targets() {
        #expect(SearchTarget.pages.allSatisfy { SearchTarget.route(page: $0.id) != nil })
        #expect(SearchTarget.route(page: "pricing") == nil)
        #expect(SearchTarget.route(page: "blog") == nil)
    }
}
