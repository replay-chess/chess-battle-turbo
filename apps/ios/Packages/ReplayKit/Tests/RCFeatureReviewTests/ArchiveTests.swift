import Foundation
import RCData
import RCDesign
import Testing

@testable import RCFeatureReview

@MainActor
@Suite("My Games")
struct ArchiveTests {
    private func model(_ filter: GamesFilter = GamesFilter(), scenario: String = "member-default") async throws -> (ArchiveModel, FixtureData) {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        return (ArchiveModel(filter: filter, api: data.layer.api, clock: InstantClock()), data)
    }

    @Test("opens with the first page and reads on at its end")
    func pages() async throws {
        let (model, _) = try await model()
        await model.appeared()
        #expect(model.phase == .ready)
        #expect(model.more == .idle)
        #expect(model.counts?.all == 52)
        let first = model.rows.count
        await model.loadMore()
        #expect(model.rows.count > first)
        #expect(Set(model.rows.map(\.ref)).count == model.rows.count)
    }

    @Test("a tab for each place games come from")
    func tabs() async throws {
        let (model, _) = try await model()
        await model.appeared()
        #expect(model.tabs == [nil, .replay, .chesscom, .lichess])
        #expect(model.count(.chesscom) == 21)
        #expect(model.count(nil) == 52)
    }

    @Test("a filter replaces the rows and shows as a chip")
    func filters() async throws {
        let (model, _) = try await model()
        await model.appeared()
        var filter = model.filter
        filter.results = [.win]
        model.apply(filter)
        #expect(model.isChanging)
        try await eventually { !model.isChanging }
        #expect(model.rows.allSatisfy { $0.result == .win })
        #expect(model.filter.chips == [.result(.win)])
        model.remove(.result(.win))
        try await eventually { !model.isChanging }
        #expect(model.filter.isEmpty)
    }

    @Test("a search waits for two letters")
    func search() async throws {
        let (model, _) = try await model()
        await model.appeared()
        model.searchText = "t"
        #expect(model.filter.search == nil)
        model.searchText = "tal"
        try await eventually { model.filter.search == "tal" && !model.isChanging }
        #expect(!model.rows.isEmpty && model.rows.allSatisfy { $0.opponent.name.localizedCaseInsensitiveContains("tal") || $0.opening?.name.localizedCaseInsensitiveContains("tal") == true })
        model.clearSearch()
        try await eventually { model.filter.search == nil }
    }

    @Test("a row follows the analysis of its game")
    func liveRow() async throws {
        let (model, _) = try await model()
        await model.appeared()
        let ref = try #require(model.rows.first { $0.analysisStatus == .queued }?.ref)
        func row() -> GameRow? { model.rows.first { $0.ref == ref } }
        model.take(RealtimeEvent(name: "analysis:progress", payload: ["gameRef": .string(ref), "from": 0, "gradedPlies": 2, "totalPlies": 9, "evals": [1, 2, 3], "best": "", "j": "ee"]))
        #expect(row()?.analysisStatus == .running)
        model.take(RealtimeEvent(name: "analysis:done", payload: ["gameRef": .string(ref), "accuracy": 81, "momentsCount": 2, "headline": "Decided by a blunder on move 9", "isClean": false]))
        #expect(row()?.analysisStatus == .done)
        #expect(row().map(ArchiveText.note)?.text == "Decided by a blunder on move 9")
    }

    @Test("says why the list is empty")
    func empty() {
        #expect(ArchiveText.empty(GamesFilter(), isLinked: false, canImport: true).primary == .play)
        var filter = GamesFilter()
        filter.search = "xx"
        #expect(ArchiveText.empty(filter, isLinked: false, canImport: true) == .init(message: "No games match “xx”.", primary: .clearSearch))
        filter.results = [.win]
        #expect(ArchiveText.empty(filter, isLinked: false, canImport: true).primary == .clearFilters)
        filter = GamesFilter()
        filter.source = .lichess
        #expect(ArchiveText.empty(filter, isLinked: false, canImport: true).primary == .linkAccount)
        #expect(ArchiveText.empty(filter, isLinked: true, canImport: true).primary == nil)
    }

    @Test("no connection: an error with a retry, and the last visit when there was one")
    func offline() async throws {
        let (model, data) = try await model()
        data.transport.setOffline(true)
        await model.appeared()
        guard case .failed(let error) = model.phase else { return #expect(Bool(false), "\(model.phase)") }
        #expect(error.isConnectivity)
        data.transport.setOffline(false)
        await model.retry()
        #expect(model.phase == .ready)

        data.transport.setOffline(true)
        let next = ArchiveModel(filter: GamesFilter(), api: data.layer.api)
        await next.appeared()
        await next.refresh()
        #expect(next.phase == .ready && next.isStale && !next.rows.isEmpty)
    }

    @Test("rating changes and results")
    func labels() {
        #expect(ArchiveText.delta(8) == "+8")
        #expect(ArchiveText.delta(-6) == "−6")
        #expect(ArchiveText.delta(0) == "0")
        #expect(ArchiveText.delta(nil) == "—")
        #expect(ArchiveText.showButton(1) == "Show 1 Game")
        #expect(ArchiveText.showButton(nil) == "Show Games")
    }
}
