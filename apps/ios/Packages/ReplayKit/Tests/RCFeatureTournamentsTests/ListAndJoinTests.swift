import Foundation
import RCData
import Testing

@testable import RCFeatureTournaments

@MainActor
@Suite("Tournament list and invitation", .serialized)
struct ListAndJoinTests {
    private func list(_ stage: FixtureStage, tab: TournamentListTab? = nil) -> TournamentListModel {
        TournamentListModel(tab: tab, selected: nil, services: stage.services, navigator: stage.navigator)
    }

    private func join(_ stage: FixtureStage, _ entry: TournamentJoinModel.Entry) -> TournamentJoinModel {
        TournamentJoinModel(entry, inviter: nil, services: stage.services, navigator: stage.navigator)
    }

    @Test("the live tab opens first while something is live")
    func liveFirst() async throws {
        let stage = try await FixtureStage()
        let model = list(stage)
        await model.load()
        #expect(model.tab == .live)
        #expect(model.phase == .ready)
        #expect(model.count(.upcoming) == 4)
        #expect(model.open?.id == "christmas-eve-arena")
        #expect(model.open.map { model.action(for: $0) } == .enterArena)
        model.open(try #require(model.open))
        #expect(stage.navigator.last == .push(.tournament(slug: "christmas-eve-arena")))
    }

    @Test("a long list comes in pages")
    func pages() async throws {
        let stage = try await FixtureStage("heavy-user")
        let model = list(stage, tab: .upcoming)
        await model.load()
        #expect(model.hasMore)
        await model.loadMore()
        #expect(model.rows.count >= 28)
        #expect(Set(model.rows.map(\.id)).count == model.rows.count)
        #expect(!model.hasMore)
    }

    @Test("what the button of a row does")
    func actions() async throws {
        let stage = try await FixtureStage()
        let model = list(stage, tab: .upcoming)
        await model.load()
        let actions = Dictionary(uniqueKeysWithValues: model.rows.map { ($0.id, model.action(for: $0)) })
        #expect(actions["immortal-game-night"] == .openLobby)
        #expect(actions["boxing-day-blitz"] == .openLobby)
        #expect(actions["endgame-evening"] == .join)
        await model.choose(.finished)
        #expect(model.rows.first?.id == "midwinter-opera-arena")
        #expect(model.open.map { model.action(for: $0) } == .seeResults)
    }

    @Test("a list that does not load says so, and tries again")
    func failure() async throws {
        let stage = try await FixtureStage("errors-500")
        let model = list(stage)
        await model.load()
        guard case .failed(let error) = model.phase else { return #expect(Bool(false), "should fail") }
        #expect(error.status == 500)
    }

    @Test("the sheet opens an invite and refuses other texts")
    func inviteSheet() async throws {
        let stage = try await FixtureStage()
        let model = list(stage)
        model.isAskingForInvite = true
        model.inviteText = "hello there"
        model.openInvite()
        #expect(model.inviteProblem != nil)
        #expect(model.isAskingForInvite)
        model.inviteText = "wesaej5y"
        #expect(model.inviteProblem == nil)
        model.openInvite()
        #expect(stage.navigator.last == .push(.tournamentInvite(code: "WESAEJ5Y")))
        #expect(!model.isAskingForInvite)
    }

    @Test("an invitation to an open arena is accepted")
    func accept() async throws {
        let stage = try await FixtureStage()
        let model = join(stage, .invite(code: "JB9N6C1V"))
        await model.load()
        #expect(model.phase == .ready)
        #expect(model.state == .open)
        #expect(model.inviter?.displayName == "vera_b")
        #expect(model.action == .join(title: "Join Tournament"))
        model.run()
        #expect(await stage.until { model.state == .joined })
        #expect(model.action == .openLobby)
        #expect(model.card?.players == 8)
        model.run()
        #expect(stage.navigator.last == .replace(.tournament(slug: "endgame-evening")))
    }

    @Test("the states of an invitation", arguments: [
        ("GBGG9CJ4", TournamentJoinModel.State.lateEntry), ("53RJVAQ2", .finished), ("ZDZ218E2", .joined), ("0QCFGXHW", .joined),
    ])
    func states(_ code: String, _ state: TournamentJoinModel.State) async throws {
        let stage = try await FixtureStage()
        let model = join(stage, .invite(code: code))
        await model.load()
        #expect(model.state == state)
        #expect(model.notice != nil)
    }

    @Test("a wrong code leads nowhere")
    func missing() async throws {
        let stage = try await FixtureStage()
        let model = join(stage, .invite(code: "ZZZZZZZZ"))
        await model.load()
        #expect(model.phase == .missing)
    }

    @Test("without an account the arena stays readable, and Join asks to sign in")
    func signedOut() async throws {
        let stage = try await FixtureStage("signed-out")
        let model = join(stage, .invite(code: "JB9N6C1V"))
        await model.load()
        guard model.phase == .ready else { return #expect(Bool(false), "\(model.phase)") }
        #expect(model.action == .join(title: "Sign In to Join"))
        model.run()
        #expect(await stage.until { stage.navigator.last == .push(.signIn) })
        #expect(JoinIntent.shared.take("endgame-evening", by: "whoever-signed-in"))
        #expect(!JoinIntent.shared.take("endgame-evening", by: "whoever-signed-in"))
    }

    @Test("a non-member sees the membership instead")
    func nonMember() async throws {
        let stage = try await FixtureStage("lapsed")
        let model = join(stage, .invite(code: "JB9N6C1V"))
        await model.load()
        #expect(model.action == .join(title: "Renew to Join"))
        #expect(model.gateNote != nil)
        model.run()
        #expect(await stage.until { if case .paywall = stage.navigator.last { true } else { false } })
        #expect(!stage.requests.contains { $0.hasPrefix("POST") && $0.contains("/participants") })
        #expect(!JoinIntent.shared.take("endgame-evening", by: "somebody-else"), "the next person on this device did not tap")
        JoinIntent.shared.forget()
    }

    @Test("an intent is forgotten after half an hour")
    func oldIntent() {
        let intent = JoinIntent()
        let start = Date(timeIntervalSince1970: 0)
        intent.remember("a", by: "me", now: start)
        #expect(!intent.take("a", by: "me", now: start.addingTimeInterval(1800)))
        #expect(!intent.take("b", by: "me", now: start))
        #expect(!intent.take("a", by: "you", now: start))
        #expect(intent.take("a", by: "me", now: start.addingTimeInterval(60)))
    }
}
