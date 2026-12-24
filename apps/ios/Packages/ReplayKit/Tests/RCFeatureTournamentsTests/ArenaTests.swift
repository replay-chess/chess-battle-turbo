import Foundation
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeatureTournaments

@MainActor
@Suite("Lobby, arena and results", .serialized)
struct ArenaTests {
    private func arena(_ stage: FixtureStage, _ slug: String, code: String? = nil) -> ArenaModel {
        ArenaModel(slug, view: nil, code: code, services: stage.services, navigator: stage.navigator)
    }

    @Test("an arena that has not started shows its lobby")
    func lobby() async throws {
        let stage = try await FixtureStage()
        let model = arena(stage, "boxing-day-blitz")
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.stage == .lobby)
        #expect(model.players.count == 17)
        #expect(model.players.first?.player.ref == model.myRef)
        #expect(model.me?.canLeave == true)
        #expect(model.inviteURL?.absoluteString.contains("ZDZ218E2") == true)
        #expect(model.untilStart > 0)
    }

    @Test("an arena by invitation opens for its host, with the code of their own answer")
    func byInvitation() async throws {
        let stage = try await FixtureStage()
        let model = arena(stage, "owls-and-friends")
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.me?.isHost == true)
        #expect(model.players.count == 5)
    }

    @Test("a running arena shows its standings")
    func live() async throws {
        let stage = try await FixtureStage()
        let model = arena(stage, "christmas-eve-arena")
        await model.load()
        #expect(model.stage == .live)
        #expect(model.room.standings?.rows.count == 24)
        #expect(model.pairing == .idle)
        #expect(model.untilEnd == 1_800_000)
        #expect(!model.isEndingSoon)
        // Without a connection there is no search.
        #expect(!model.canFind)
    }

    @Test("somebody who has not joined looks on, and can still join")
    func watching() async throws {
        let stage = try await FixtureStage()
        let model = arena(stage, "bullet-before-dinner")
        await model.load()
        #expect(model.stage == .live)
        #expect(model.pairing == .watching(canJoin: true))
        await model.join()
        #expect(model.me?.participant == true)
        #expect(model.pairing == .idle)
        #expect(model.card?.players == 13)
    }

    @Test("a finished arena goes on to its results, an unknown one is not found")
    func elsewhere() async throws {
        let stage = try await FixtureStage()
        await arena(stage, "kasparov-night").load()
        #expect(stage.navigator.last == .replace(.tournamentResults(slug: "kasparov-night")))
        let unknown = arena(stage, "no-such-arena")
        await unknown.load()
        #expect(unknown.phase == .missing)
    }

    @Test("no connection to the server is an error with a way back, never an empty arena")
    func failure() async throws {
        let stage = try await FixtureStage("errors-500")
        let model = arena(stage, "christmas-eve-arena")
        await model.load()
        guard case .failed = model.phase else { return #expect(Bool(false), "\(model.phase)") }
    }

    @Test("leaving and starting")
    func buttons() async throws {
        let stage = try await FixtureStage()
        let model = arena(stage, "boxing-day-blitz")
        await model.load()
        var said: [String] = []
        model.toast = { said.append($0) }
        model.leave()
        #expect(await stage.until { !said.isEmpty })
        #expect(said == ["You left the tournament"])
        #expect(stage.requests.contains { $0.hasPrefix("DELETE") })
        model.start()
        #expect(await stage.until { !model.isStarting })
        #expect(stage.requests.contains { $0.hasPrefix("POST") && $0.contains("/start") })
    }

    @Test("Find Match, the opponent, and the game that opens by itself")
    func pairing() async throws {
        let stage = try await FixtureStage(connects: true)
        let model = arena(stage, "christmas-eve-arena")
        model.appear()
        await model.load()
        #expect(await stage.until { model.isConnected && model.room.topBoard != nil })
        #expect(model.canFind)
        // A result comes in, and the table follows without a request.
        #expect(await stage.untilLong { model.room.standings?.version == 48 })
        model.find()
        #expect(await stage.until { model.pairing == .searching })
        #expect(await stage.untilLong { model.pairing == .matched })
        #expect(model.room.entry.opponent?.displayName == "e4_enjoyer")
        #expect(model.room.entry.side == .black)
        #expect(await stage.untilLong { if case .push(.game) = stage.navigator.last { true } else { false } })
        #expect(model.pairing == .inGame)
        model.disappear()
    }

    @Test("the search ends in the background, and the card says so")
    func searchLeft() {
        #expect(ArenaCopy.searchEnded(.left, score: nil) == "Your search stopped when you left the app.")
        #expect(ArenaCopy.searchEnded(.ended, score: 7) == "The arena has closed. Your final score: 7.")
        #expect(ArenaCopy.searching(1184, 7_900) == "Finding an opponent near 1184 · 0:07")
        #expect(ArenaCopy.searching(nil, 61_000) == "Finding an opponent · 1:01")
    }

    // MARK: Results

    private func results(_ stage: FixtureStage, _ slug: String) -> TournamentResultsModel {
        TournamentResultsModel(slug, services: stage.services, navigator: stage.navigator)
    }

    @Test("the podium stands second, first, third")
    func podium() async throws {
        let stage = try await FixtureStage()
        let model = results(stage, "midwinter-opera-arena")
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.podium.map(\.rank) == [2, 1, 3])
        #expect(model.hasGames)
        let mine = try #require(model.mine)
        #expect(ResultsCopy.headline(mine) == "13th of 20")
        #expect(ResultsCopy.stats(mine, pool: .blitz).hasPrefix("4 pts · "))
        model.reviewGames()
        #expect(stage.navigator.last == .push(.games(GamesFilter(tournament: "midwinter-opera-arena"))))
    }

    @Test("joined without a game: nothing to review")
    func noGames() async throws {
        let stage = try await FixtureStage()
        let model = results(stage, "fischer-friday")
        await model.load()
        #expect(model.mine?.played == false)
        #expect(!model.hasGames)
    }

    @Test("the results of a running arena are its live screen")
    func notFinished() async throws {
        let stage = try await FixtureStage()
        await results(stage, "christmas-eve-arena").load()
        #expect(stage.navigator.last == .replace(.tournament(slug: "christmas-eve-arena")))
    }

    @Test("without an account the results are open")
    func signedOut() async throws {
        let stage = try await FixtureStage("signed-out")
        let model = results(stage, "midwinter-opera-arena")
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.mine == nil)
    }
}
