import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeaturePlay

@MainActor
@Suite("Shared position")
struct SharedPositionTests {
    private func open(_ code: String = "nt3q5sa2", _ scenario: String = "member-default") async throws -> (SharedPositionModel, FixtureStage) {
        let stage = try await FixtureStage(scenario)
        let model = SharedPositionModel(code, services: stage.services, navigator: stage.navigator)
        await model.load()
        return (model, stage)
    }

    private func position(_ model: SharedPositionModel) throws -> SharedPosition {
        guard case .loaded(let s) = model.phase else { throw SharedPositionMissing() }
        return s
    }
    private struct SharedPositionMissing: Error {}

    @Test("shows who shared it, its tags and its link")
    func shows() async throws {
        let (model, _) = try await open()
        let s = try position(model)
        #expect(SharedPositionCopy.overline(s, isOwner: false) == "Shared position · from vera_b")
        #expect(SharedPositionCopy.tags(s) == ["Black to move", "Linares 1998", "endgame"])
        #expect(!model.isOwner(s) && model.viewer == .member)
        #expect(model.url.path() == "/s/nt3q5sa2")
    }

    @Test("a friend game from it is never rated, a bot game plays the side to move")
    func games() async throws {
        let (model, stage) = try await open()
        let s = try position(model)
        #expect(SharedPositionModel.challenge(s) == NewChallenge(start: .shared(code: "nt3q5sa2"), tc: .m3i2, color: .random, rated: false))
        let game = SharedPositionModel.botGame(s)
        #expect(game.start == .position(ref: "topalov-shirov-1998") && game.color == .black)
        model.playBot(s)
        #expect(await stage.until { stage.navigator.last != nil || model.problem != nil })
        guard case .push(.game) = stage.navigator.last else { return #expect(Bool(false), "\(model.problem ?? "-")") }
    }

    @Test("a guest is asked to sign in, an unknown code is not found")
    func others() async throws {
        #expect(try await open("nt3q5sa2", "signed-out").0.viewer == .guest)
        #expect(try await open("zzzzzzzz").0.phase == .missing)
    }

    @Test("sharing makes one link and keeps it")
    func shares() async throws {
        let stage = try await FixtureStage()
        let hub = try await stage.services.api.value(.playHub())
        let model = SharePositionModel(PositionToShare(hub.positions[0]), services: stage.services) { _ in }
        model.note = "  Look at this  "
        model.create()
        model.create()
        #expect(await stage.until { model.link != nil || model.problem != nil })
        #expect(model.link?.path().hasPrefix("/s/") == true)
        #expect(stage.requests.filter { $0 == "POST /api/shared-positions" }.count == 1)
    }

    @Test("a membership that ended meanwhile hands over to the paywall")
    func sharingNeedsAMembership() async throws {
        let positions = try await FixtureStage().services.api.value(.playHub()).positions
        let stage = try await FixtureStage("errors-402")
        var missing: PaywallReason?
        let model = SharePositionModel(PositionToShare(positions[0]), services: stage.services) { missing = $0 }
        model.create()
        #expect(await stage.until { missing != nil || model.problem != nil })
        #expect(missing != nil && model.problem == nil)
    }
}
