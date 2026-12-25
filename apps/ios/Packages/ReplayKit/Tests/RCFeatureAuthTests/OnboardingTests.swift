import Foundation
import RCData
import Testing

@testable import RCFeatureAuth

@Suite("Onboarding rules")
struct OnboardingRulesTests {
    private func me(
        _ step: OnboardingStep, member: Bool = false, linked: [ChessProvider] = [], name: String = "Vera Menchik", email: String = "vera+chess@example.com"
    ) -> Me {
        Me(
            user: MeUser(ref: "u1", code: "VERA", name: name, email: email, onboarded: false),
            entitlement: Entitlement(
                state: member ? .member : .none, member: member, entitled: member, trial: TrialState(active: false, used: false, eligible: true)),
            onboarding: OnboardingState(step: step, done: false),
            accounts: linked.map { MeAccount(provider: $0, username: "vera_\($0.rawValue)", status: .linked) })
    }

    @Test func whereThePersonGoesOn() {
        #expect(OnboardingRules.start(for: me(.welcome)) == .welcome)
        #expect(OnboardingRules.start(for: me(.link)) == .link)
        #expect(OnboardingRules.start(for: me(.link, linked: [.chesscom])) == .level)
        #expect(OnboardingRules.start(for: me(.confirm, linked: [.lichess])) == .confirm)
        #expect(OnboardingRules.start(for: me(.confirm)) == .link)
        #expect(OnboardingRules.start(for: me(.goals)) == .goals)
        #expect(OnboardingRules.start(for: me(.activating)) == .plan)
        #expect(OnboardingRules.start(for: me(.done)) == .plan, "Done without a membership is the plan step.")
        #expect(OnboardingRules.start(for: me(.plan, member: true)) == .done)
        #expect(OnboardingRules.start(for: me(.goals, member: true)) == .goals)
    }

    @Test func names() {
        #expect(OnboardingRules.displayName(me(.welcome, linked: [.lichess])) == "vera_lichess")
        #expect(OnboardingRules.displayName(me(.welcome)) == "Vera")
        #expect(OnboardingRules.displayName(me(.welcome, name: "Anonymous User")) == "vera")
        #expect(OnboardingRules.displayName(me(.welcome, name: " ", email: "")) == "there")
        #expect(OnboardingRules.displayName(me(.welcome, name: "<b>Vera</b>")) == "bVera/b")
    }

    @Test(arguments: [
        (" @knightowl_88 ", "knightowl_88"), ("ab", nil), ("with space", nil), ("knight-owl", "knight-owl"), (String(repeating: "a", count: 26), nil),
    ] as [(String, String?)])
    func usernames(_ typed: String, _ name: String?) { #expect(OnboardingRules.username(typed) == name) }

    private func ratings(_ json: String) throws -> AccountRatings { try JSONDecoder().decode(AccountRatings.self, from: Data(json.utf8)) }

    @Test func theLevelOfALinkedAccount() throws {
        let chessCom = try ratings(#"{"bullet":{"rating":951,"games":96},"blitz":{"rating":1088,"games":214},"rapid":{"rating":1179,"games":131}}"#)
        let blitz = try #require(BandSuggestion(chessCom, provider: .chesscom))
        #expect(blitz.source == "chesscom:blitz")
        #expect(blitz.band == .r800to1200)
        #expect(blitz.initialRating == 1088)

        // Ten games count more than a few, and Lichess numbers are higher for the same strength.
        let lichess = try ratings(#"{"rapid":{"rating":1650,"games":9},"classical":{"rating":1690,"games":12}}"#)
        let classical = try #require(BandSuggestion(lichess, provider: .lichess))
        #expect(classical.source == "lichess:classical")
        #expect(classical.initialRating == 1590)
        #expect(classical.band == .r1200to1600)
        #expect(classical.shownRating == 1690)

        #expect(BandSuggestion(lichess, provider: .chesscom)?.pool == .rapid, "Chess.com has no classical pool.")
        #expect(BandSuggestion(try ratings("{}"), provider: .chesscom) == nil)
        #expect(BandSuggestion(try ratings(#"{"daily":{"rating":2900,"games":50}}"#), provider: .chesscom)?.initialRating == 2400)
    }

    /// `day-preview.test.ts`
    @Test func minutesFallOnTheGoals() {
        #expect(SampleDay([.stopBlundering, .studyLegends], minutes: 10).rows.map(\.minutes) == [6, 4])
        #expect(SampleDay([.stopBlundering], minutes: 20).rows.map(\.minutes) == [20])
        #expect(SampleDay([.playFriends], minutes: 5).rows.map(\.minutes) == [nil])
        for minutes in [5, 10, 20] {
            let all = SampleDay(Set(OnboardingGoal.offered), minutes: minutes)
            #expect(all.rows.compactMap(\.minutes).reduce(0, +) == minutes)
            #expect(all.rows.compactMap(\.minutes).allSatisfy { $0 >= 1 })
        }
        #expect(SampleDay.split(2, by: [1, 1, 1]) == [1, 1, 1], "Never below a minute, even when the sum is over.")
        #expect(SampleDay([], minutes: 10).rows.isEmpty)
    }

    /// The samples are real positions with the side to move that the page says.
    @Test func everyBandButTheFirstHasAPuzzle() {
        for band in RatingBand.offered { #expect((band.samplePuzzle == nil) == (band == .newToChess)) }
    }

    @Test func olderAnswersGoAlong() {
        let older = OnboardingPatch(step: .goals, ratingBand: .some(.r800to1200), ratingBandSource: "self", initialRating: 1000)
        let all = OnboardingPatch(step: .plan, goals: [.playFriends], dailyMinutes: 5).over(older)
        #expect(all == OnboardingPatch(step: .plan, ratingBand: .some(.r800to1200), ratingBandSource: "self", initialRating: 1000, goals: [.playFriends], dailyMinutes: 5))
    }
}

@Suite("Import card")
struct ImportCardTests {
    private func status(_ run: String, first: String = "null") throws -> ImportStatus {
        let base = #""ref":"r1","provider":"chesscom","trigger":"initial","seen":0,"skipped":0,"analysisQueued":0,"analysed":0,"startedAt":null,"finishedAt":null,"updatedAt":"2026-12-24T18:30:00.000Z""#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { try Date($0.singleValueContainer().decode(String.self), strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
        return try decoder.decode(ImportStatus.self, from: Data("{\"runs\":[{\(base),\(run)}],\"firstReview\":\(first)}".utf8))
    }

    private func card(_ status: ImportStatus?, linked: [ChessProvider] = [.chesscom], member: Bool = true, place: ImportCard.Place = .done, left: Double? = nil) -> ImportCard {
        ImportCard(status, linked: linked, isMember: member, isTrial: true, place: place, secondsLeft: left)
    }

    @Test func beforeAnythingRuns() {
        #expect(card(nil, linked: []).title == "Your Games")
        #expect(card(nil).bar == .open)
        #expect(card(nil, member: false).hint == "Starts as soon as your trial is confirmed.")
        #expect(card(nil, member: false, place: .activating).hint == "Waiting for your trial to start. Runs in the background either way.")
    }

    @Test func saving() throws {
        let status = try status(#""status":"running","phase":"saving","imported":212,"total":480,"error":null"#)
        let saving = card(status, left: 118)
        #expect(saving.count == "212 / 480")
        #expect(saving.bar == .share(212.0 / 480))
        #expect(saving.hint == "About 2 minutes left. We’ll show your first review on Home.")
        #expect(!ImportCard.isSettled(status))
        #expect(ImportCard.time(59) == "Less than a minute")
        #expect(ImportCard.time(89) == "About a minute")
    }

    @Test func imported() throws {
        let clean = try status(#""status":"done","phase":null,"imported":480,"total":480,"error":null"#, first: #"{"gameRef":"g","analysisStatus":"done","momentsCount":0}"#)
        #expect(card(clean).count == "480 games")
        #expect(card(clean).hint == "Your last game was clean. Nice.")
        #expect(ImportCard.isSettled(clean))
        let one = try status(#""status":"done","phase":null,"imported":1,"total":1,"error":null"#, first: #"{"gameRef":"g","analysisStatus":"done","momentsCount":1}"#)
        #expect(card(one).count == "1 game")
        #expect(card(one).hint == "The coach found 1 moment in your last game. They’re first on Home.")
        let empty = try status(#""status":"done","phase":null,"imported":0,"total":0,"error":null"#)
        #expect(card(empty).hint == "Nothing to import yet. Your first game here starts your Mistake Bank.")
    }

    @Test func failed() throws {
        let upstream = try status(#""status":"failed","phase":null,"imported":212,"total":480,"error":{"code":"upstream","at":"2026-12-24T18:30:00.000Z","retryAt":null}"#)
        #expect(card(upstream).title == "Import Stopped at 212 of 480")
        #expect(card(upstream).isBad)
        #expect(card(upstream).retry == "r1")
        #expect(card(upstream, member: false).retry == nil, "Only members can start an import again.")
        let closed = try status(#""status":"failed","phase":null,"imported":0,"total":null,"error":{"code":"closed","at":"2026-12-24T18:30:00.000Z","retryAt":null}"#)
        #expect(card(closed).title == "Import Stopped at 0 games")
        #expect(card(closed).retry == nil)
    }
}

@Suite("Lichess permission")
struct LichessRequestTests {
    /// RFC 7636, appendix B.
    @Test func challenge() {
        #expect(LichessRequest.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func address() throws {
        let request = LichessRequest(environment: .dev)
        let items = try #require(URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems)
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value) })
        #expect(query["client_id"] == "replay-chess-dev")
        #expect(query["redirect_uri"] == "tech.playchess.app:/lichess")
        #expect(query["code_challenge_method"] == "S256")
        #expect(query["scope"] == nil)
        #expect((43...128).contains(request.verifier.count))
        #expect(request != LichessRequest(environment: .dev))
        #expect(LichessRequest(environment: .production).url.absoluteString.contains("client_id=playchess.tech"))
    }

    @Test func answers() throws {
        let request = LichessRequest(environment: .dev, verifier: "v", state: "s")
        #expect(try request.code(from: URL(string: "tech.playchess.app:/lichess?code=abc&state=s")!) == "abc")
        #expect(throws: LichessFailure.stale) { try request.code(from: URL(string: "tech.playchess.app:/lichess?code=abc&state=other")!) }
        #expect(throws: LichessFailure.denied) { try request.code(from: URL(string: "tech.playchess.app:/lichess?error=access_denied&state=s")!) }
    }
}

@MainActor
@Suite("Onboarding")
struct OnboardingTests {
    private func model(
        _ scenario: String = "new-user", at step: OnboardingStep? = nil, store: FixtureStore = FixtureStore(pause: .zero), lichess: FixtureLichess = FixtureLichess()
    ) async throws -> (OnboardingModel, AppServices) {
        var config = AppConfig.placeholder
        config.storePurchasesEnabled = true
        let data = try FixtureData(scenario, config: config, speed: 0)
        await data.started()
        let app = AppServices(data, config: config, store: store)
        return (OnboardingModel(app, at: step, lichess: lichess, pace: .atOnce), app)
    }

    @Test func fromWelcomeToDone() async throws {
        let (model, app) = try await model()
        #expect(model.step == .welcome)
        await model.entered()
        #expect(model.trialDays == 7)
        await model.start()
        #expect(model.step == .link)
        #expect(app.session.me?.onboarding?.step == .link, "The answer of the server is in the session.")

        model.username = "@knightowl_88"
        await model.continueFromLink()
        guard case .found = model.lookup else { Issue.record("not found: \(model.lookup)"); return }
        #expect(model.step == .link, "The profile is shown before the next step.")
        await model.continueFromLink()
        #expect(model.step == .confirm)
        await model.entered()
        await model.thatsMe()
        #expect(model.step == .level)
        #expect(app.session.me?.accounts?.first?.username == "knightowl_88")
        #expect(model.band == .r800to1200)
        #expect(model.suggestion?.provider == .chesscom)

        await model.saveLevel()
        #expect(model.step == .goals)
        #expect(app.session.me?.onboarding?.ratingBandSource == model.suggestion?.source)
        await model.saveGoals()
        #expect(model.step == .plan)
        #expect(app.session.me?.onboarding?.goals == [.stopBlundering, .studyLegends])

        await model.entered()
        #expect(model.offer?.button == "Start 7-Day Free Trial")
        await model.buy()
        #expect(model.step == .done)
        #expect(app.session.isMember)
        #expect(app.session.me?.onboarding?.done == false, "The app must not leave the last page by itself.")
        await model.entered()
        #expect(model.canLeave)
        #expect(app.session.me?.user.onboarded == false)
        model.leave(with: DetachedNavigator())
        #expect(app.session.me?.user.onboarded == true)
        #expect(app.session.me?.onboarding?.done == true)
    }

    @Test func notNowOpensTheAppForThisPerson() async throws {
        let (model, app) = try await model(at: .plan)
        let ref = try #require(app.session.me?.user.ref)
        #expect(!app.prefs.device.planDeclinedBy.contains(ref))
        model.declinePlan()
        #expect(app.prefs.device.planDeclinedBy.contains(ref))
    }

    @Test func lichess() async throws {
        let (model, app) = try await model(at: .link)
        await model.connectLichess()
        #expect(model.step == .confirm)
        #expect(app.session.me?.accounts?.map(\.provider) == [.lichess])
        await model.entered()
        await model.thatsMe()
        #expect(model.step == .level)
    }

    @Test(arguments: [
        (LichessFailure.cancelled, nil), (.denied, "Access wasn’t approved on Lichess. Try again, or skip."),
        (.unreachable, "Lichess didn’t answer. Try again."),
    ] as [(LichessFailure, String?)])
    func lichessSaysNo(_ failure: LichessFailure, _ words: String?) async throws {
        let (model, app) = try await model(at: .link, lichess: FixtureLichess(failure))
        await model.connectLichess()
        #expect(model.step == .link)
        #expect(model.lichessProblem == words)
        #expect(model.work == nil)
        #expect(app.session.me?.accounts?.isEmpty != false)
    }

    @Test func aNameThatCannotBe() async throws {
        let (model, _) = try await model(at: .link)
        await model.continueFromLink()
        #expect(model.lookup == .missing)
        model.username = "a b"
        #expect(model.lookup == .none)
        await model.lookUp()
        #expect(model.lookup == .wrongFormat)
    }

    /// "errors" refuses everything: the steps go on, and the person hears about it.
    @Test func aServerThatRefuses() async throws {
        let (model, app) = try await model("errors", at: .link)
        model.username = "knightowl_88"
        await model.lookUp()
        #expect(LinkStep.words(model.lookup) != nil || model.lookup == .linkedElsewhere || model.secondsLeft(until: 1) == 0)
        if case .found = model.lookup { Issue.record("found") }
        #expect(app.session.isSignedIn)
    }

    @Test func approvalAndServerTrouble() async throws {
        let (pending, _) = try await model(at: .plan, store: FixtureStore(.pending, pause: .zero))
        await pending.entered()
        await pending.buy()
        #expect(pending.step == .activating)
        #expect(pending.waiting == .approval)

        let (cancelled, _) = try await model(at: .plan, store: FixtureStore(.cancels, pause: .zero))
        await cancelled.buy()
        #expect(cancelled.step == .plan)
        #expect(cancelled.planProblem == nil)

        let (failed, _) = try await model(at: .plan, store: FixtureStore(.fails, pause: .zero))
        await failed.buy()
        #expect(failed.planProblem == "Payment didn’t go through. You weren’t charged.")

        let (noTrial, _) = try await model(at: .plan, store: FixtureStore(.noTrial, pause: .zero))
        await noTrial.entered()
        #expect(noTrial.trialDays == nil)
        #expect(noTrial.offer?.button == "Start Coaching")
    }

    @Test func backGoesOneStep() async throws {
        let (model, _) = try await model(at: .goals)
        model.back()
        #expect(model.step == .level)
        model.back()
        #expect(model.step == .link)
        model.back()
        #expect(model.step == .welcome)
        #expect(model.previous == nil)
    }

    /// "What you’ve chosen so far is kept", also what no "Continue" has saved.
    @Test func signingOutKeepsTheChoices() async throws {
        let config = AppConfig.placeholder
        let data = try FixtureData("new-user", config: config, speed: 0)
        await data.started()
        let app = AppServices(data, config: config, store: FixtureStore(pause: .zero))
        let model = OnboardingModel(app, at: .goals, lichess: FixtureLichess(), pace: .atOnce)
        func saves() -> Int { data.transport.requests.count { $0.contains("PATCH") && $0.contains("/api/me/onboarding") } }
        model.toggle(.improveEndgames)
        await model.signOut()
        #expect(saves() == 1)
        #expect(!app.session.isSignedIn)
    }

    /// A save that did not work is tried again for a while. By then somebody else may be signed in.
    @Test func aLateSaveIsNotForTheNextPerson() async throws {
        let data = try FixtureData("new-user", speed: 0)
        await data.started()
        let app = AppServices(data, config: .placeholder, store: FixtureStore(pause: .zero))
        let model = OnboardingModel(
            app, at: .welcome, lichess: FixtureLichess(), pace: OnboardingModel.Pace(patience: .zero, retries: [.milliseconds(80), .milliseconds(80)]))
        func saves() -> Int { data.transport.requests.count { $0.contains("PATCH") && $0.contains("/api/me/onboarding") } }
        data.transport.setOffline(true)
        await model.start()
        #expect(model.step == .link, "The person does not wait for the network.")
        try await Task.sleep(for: .milliseconds(30))
        let before = saves()
        app.session.update { $0.user.ref = "usr_somebody_else" }
        data.transport.setOffline(false)
        try await Task.sleep(for: .milliseconds(300))
        #expect(saves() == before)
        #expect(model.notice == nil)
    }

    /// The same without a change of person: the save arrives by itself.
    @Test func aSaveIsTriedAgain() async throws {
        let data = try FixtureData("new-user", speed: 0)
        await data.started()
        let app = AppServices(data, config: .placeholder, store: FixtureStore(pause: .zero))
        let model = OnboardingModel(
            app, at: .welcome, lichess: FixtureLichess(), pace: OnboardingModel.Pace(patience: .zero, retries: [.milliseconds(80), .milliseconds(80)]))
        data.transport.setOffline(true)
        await model.start()
        try await Task.sleep(for: .milliseconds(30))
        #expect(app.session.me?.onboarding?.step == .welcome)
        data.transport.setOffline(false)
        for _ in 0..<100 where app.session.me?.onboarding?.step != .link { try await Task.sleep(for: .milliseconds(10)) }
        #expect(app.session.me?.onboarding?.step == .link)
        #expect(model.notice == nil)
    }

    /// The phone says "member", the server says "no plan": the last page must not send the person round in circles.
    @Test func twoAnswersAboutTheMembership() async throws {
        let (model, app) = try await model("errors", at: .done)
        app.session.update {
            $0.entitlement.entitled = true
            $0.entitlement.member = true
        }
        await model.entered()
        #expect(model.step == .plan || model.canLeave)
        if model.step == .plan { #expect(!app.session.isMember, "The plan step would lead straight back.") }
    }

    @Test func aMemberHasNoPlanStep() async throws {
        let (model, _) = try await model("member-default", at: .goals)
        await model.saveGoals()
        #expect(model.step == .done)
    }
}
