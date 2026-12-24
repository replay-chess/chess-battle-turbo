import Foundation
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeaturePlay

@MainActor
@Suite("Friend challenge")
struct ChallengeTests {
    private func challenge(_ code: String) async throws -> (Challenge, FixtureStage) {
        let stage = try await FixtureStage()
        return (try await stage.services.api.value(.challenge(code)), stage)
    }

    private static let codes = ["BRRXJXTV", "DDHKHT7K", "DH43FVR9", "FD04YWPM", "FM1FFVW7", "NJANX1WT", "QA8Q7538"]

    @Test("every state of a link, for everybody who can open it")
    func states() async throws {
        let stage = try await FixtureStage()
        var challenge = try await stage.services.api.value(.challenge(Self.codes[0]))
        var me = try #require(stage.services.session.me)
        me.user.ref = "somebody-else"
        challenge.status = .open
        #expect(JoinState(challenge, me: nil, isMember: false) == .guest)
        #expect(JoinState(challenge, me: me, isMember: true) == .ready)
        #expect(JoinState(challenge, me: FixtureViewer.nonmember.me, isMember: false) == .paywall(.trialAvailable))
        challenge.status = .accepted
        challenge.gameRef = "g1"
        #expect(JoinState(challenge, me: nil, isMember: false) == .started(game: "g1"))
        challenge.status = .expired
        #expect(JoinState(challenge, me: me, isMember: true) == .unavailable(.expired))
        for status in [Challenge.Status.cancelled, .declined, .unavailable, .unknown] {
            challenge.status = status
            #expect(JoinState(challenge, me: me, isMember: true) == .unavailable(.unknown))
        }
        // My own link.
        challenge.creator.ref = me.user.ref
        challenge.status = .open
        #expect(JoinState(challenge, me: me, isMember: true) == .own)
        challenge.status = .accepted
        #expect(JoinState(challenge, me: me, isMember: true) == .mine(game: "g1"))
        challenge.status = .cancelled
        #expect(JoinState(challenge, me: me, isMember: true) == .unavailable(.unknown))
    }

    @Test("links of the first version of the site are recognised")
    func legacy() {
        #expect(JoinState.isLegacy("cmh2k3j4h5k6j7h8g9f0a1b2c"))
        #expect(!JoinState.isLegacy("DDHKHT7K"))
    }

    @Test("the words agree with the options of the link")
    func words() async throws {
        var (c, _) = try await challenge(Self.codes[0])
        c.creatorColor = .white
        #expect(ChallengeCopy.colourLine(c) == "You play Black")
        c.creatorColor = .random
        #expect(ChallengeCopy.colourLine(c) == "Random, decided when you accept")
        c.position = nil
        c.startFrom = .start
        c.rated = false
        #expect(ChallengeCopy.overline(c, to: nil).hasSuffix("casual · from the start"))
        #expect(ChallengeCopy.acceptBody(c) == "From the standard start. Your colour is decided when you accept.")
    }

    @Test("accepting opens the game, once")
    func accepts() async throws {
        let stage = try await FixtureStage()
        var open: String?
        for code in Self.codes where open == nil {
            let model = ChallengeAcceptModel(code, services: stage.services, navigator: stage.navigator)
            await model.load()
            guard case .loaded(let c) = model.phase, model.state(c) == .ready else { continue }
            open = code
            model.accept()
            model.accept()
            #expect(await stage.until { stage.navigator.last != nil || model.problem != nil })
            guard case .replace(.game) = stage.navigator.last else { return #expect(Bool(false), "\(String(describing: model.problem))") }
            #expect(stage.requests.filter { $0.hasPrefix("POST /api/challenges/\(code)/accept") }.count == 1)
        }
        #expect(open != nil, "the fixtures have a link that can be accepted")
    }

    @Test("an unknown code is a dead link")
    func missing() async throws {
        let stage = try await FixtureStage()
        let model = ChallengeAcceptModel("ZZZZZZZZ", services: stage.services, navigator: stage.navigator)
        await model.load()
        #expect(model.phase == .missing(.unknown))
    }

    @Test("my own link waits, and cancelling ends it")
    func cancels() async throws {
        let stage = try await FixtureStage()
        let hub = PlayHubModel(PlayHubLink(tab: .friend), services: stage.services, navigator: stage.navigator)
        await hub.load()
        hub.play()
        #expect(await stage.until { stage.navigator.last != nil })
        guard case .push(.challenge(let code)) = stage.navigator.last else { return #expect(Bool(false)) }
        let model = ChallengeShareModel(code, services: stage.services, navigator: stage.navigator)
        await model.load()
        #expect(model.phase == .waiting)
        #expect(model.url.absoluteString.contains("/join/\(code)"))
        model.cancel()
        #expect(await stage.until { model.phase == .cancelled })
        #expect(model.canRepeat)
    }
}

@MainActor
@Suite("Legend practice start")
struct LegendStartTests {
    @Test("opens a game")
    func starts() async throws {
        let stage = try await FixtureStage()
        let model = LegendStartModel(slug: "opera-game", entry: .playhub, color: .random, services: stage.services, navigator: stage.navigator)
        #expect(model.color != .random)
        await model.start()
        guard case .replace(.game) = stage.navigator.last else { return #expect(Bool(false), "\(model.phase)") }
    }

    @Test("without a membership it says what is missing and sends nothing")
    func nonMember() async throws {
        let stage = try await FixtureStage("non-member")
        let model = LegendStartModel(slug: "opera-game", entry: .playhub, color: nil, services: stage.services, navigator: stage.navigator)
        await model.start()
        guard case .paywall = model.phase else { return #expect(Bool(false), "\(model.phase)") }
        #expect(!stage.requests.contains { $0.hasPrefix("POST /api/games") })
    }

    @Test("a server error can be tried again")
    func fails() async throws {
        let stage = try await FixtureStage("errors-500")
        let model = LegendStartModel(slug: "opera-game", entry: .playhub, color: nil, services: stage.services, navigator: stage.navigator)
        await model.start()
        guard case .failed = model.phase else { return #expect(Bool(false), "\(model.phase)") }
    }
}
