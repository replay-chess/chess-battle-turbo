import Foundation
import RCData
import Testing

@testable import RCFeatureMembership

/// The app of a fixture person, with a store that answers at once.
@MainActor
private func app(_ scenario: String, store: FixtureStore = FixtureStore(pause: .zero), sells: Bool = true) async throws -> AppServices {
    var config = AppConfig.placeholder
    config.storePurchasesEnabled = sells
    let data = try FixtureData(scenario, config: config, speed: 0)
    await data.started()
    return AppServices(data, config: config, store: store)
}

@MainActor
@Suite("Plan card")
struct MembershipCopyTests {
    private func copy(
        _ scenario: String, sells: Bool = true, store: FixtureStore.Behaviour = .buys, change: (inout MembershipView) -> Void = { _ in }
    ) async throws -> MembershipCopy {
        let app = try await app(scenario, store: FixtureStore(store, pause: .zero), sells: sells)
        await app.purchases.load()
        var view = try await app.api.value(.membership())
        change(&view)
        return MembershipCopy(
            view, offers: app.purchases.isOpen, products: app.purchases.products, now: Date(timeIntervalSince1970: app.clock.nowMs / 1000),
            zone: TimeZone(identifier: "Europe/London")!)
    }

    /// No price of the website anywhere: this app does not sell that one (ARCHITECTURE R11).
    @Test func aMemberOfTheWebsite() async throws {
        let copy = try await copy("member-default")
        #expect(copy.tag == "Active")
        #expect(copy.title == "Coaching")
        #expect(copy.line == "Billed monthly")
        #expect(copy.note == "Renews on 5 Jan 2027")
        #expect(copy.main == nil, "No plan switch, no lifetime, no portal.")
        #expect(copy.other == .cancel)
        #expect(copy.biller == nil)
    }

    @Test func aMemberOfTheAppStore() async throws {
        let copy = try await copy("store-member-ios")
        #expect(copy.title == "Coaching · yearly")
        #expect(copy.line == "$50.00 a year")
        #expect(copy.main == .manageInStore)
        #expect(copy.other == nil)
        #expect(copy.biller == "Billed by the App Store.")
    }

    @Test func aMemberOfGooglePlay() async throws {
        let copy = try await copy("store-member-android")
        #expect(copy.main == nil && copy.other == nil)
        #expect(copy.line == "Billed monthly")
        #expect(copy.biller?.contains("Google Play") == true)
    }

    @Test func aTrial() async throws {
        let copy = try await copy("trial")
        #expect(copy.line == "Trial · 5 days left")
        #expect(copy.strip == .init(day: 3, of: 7, text: "Day 3 of 7 · first charge 29 Dec"))
        #expect(copy.note == "The first charge is on 29 Dec. Cancel before and you won’t be charged. One free trial per person.")
        #expect(copy.other == .cancelTrial)
    }

    @Test func leavingAndComingBack() async throws {
        let cancelling = try await copy("member-default") { view in
            view.state = .cancelling
            view.actions.cancel = false
            view.actions.resume = true
        }
        #expect(cancelling.tag == "Cancels 5 Jan")
        #expect(cancelling.line == "Ends on 5 Jan 2027")
        #expect(cancelling.main == .resume)
        let trial = try await copy("trial") { view in
            view.state = .trialCancelled
            view.actions.resume = true
        }
        #expect(trial.main == .keepTrial)
        #expect(trial.tag == "Trial ends 29 Dec")
        let paused = try await copy("paused")
        #expect(paused.line == "Paused until 20 Jan")
        #expect(paused.main == .resumeNow)
        let switching = try await copy("member-default") { view in
            view.state = .switching
            view.actions.keepYearly = true
        }
        #expect(switching.main == .keepYearly)
        #expect(switching.line == "Yearly until 5 Jan 2027")
    }

    @Test func aFailedPayment() async throws {
        let web = try await copy("payment-problem")
        #expect(web.problem == "Your payment on 23 Dec didn’t go through. We will retry on 25 Dec. You keep your membership until 27 Dec.")
        #expect(web.main == .support)
        #expect(web.tone == .bad)
        let store = try await copy("payment-problem") { $0.managedBy = .appStore }
        #expect(store.problem == "Your payment on 23 Dec didn’t go through. Update your payment method in the App Store.")
        #expect(store.main == .manageInStore)
    }

    @Test func withoutAMembership() async throws {
        let ended = try await copy("lapsed")
        #expect(ended.line == "Ended on 19 Dec 2026")
        #expect(ended.main == .renew)
        #expect(!ended.isMember)
        // The App Store has the last word on the trial (R29), and "Renew" leads to its offer.
        #expect(ended.note == "Your games, reviews and Mistake Bank are all still here.")
        #expect(
            try await copy("lapsed", store: .noTrial).note
                == "Your free trial has been used. Your games, reviews and Mistake Bank are all still here.")
        let none = try await copy("non-member")
        #expect(none.title == "No Membership")
        #expect(none.main == .seePlans)
        // The switch takes every way to buy away.
        #expect(try await copy("lapsed", sells: false).main == nil)
        #expect(try await copy("lapsed", sells: false).note == "Your games, reviews and Mistake Bank are all still here.")
        #expect(try await copy("non-member", sells: false).main == nil)
        #expect(try await copy("store-member-ios", sells: false).line == "Billed yearly")
    }
}

@MainActor
@Suite("Paywall")
struct PaywallTests {
    private func model(_ scenario: String, _ reason: PaywallReason = .trialAvailable, store: FixtureStore = FixtureStore(pause: .zero), sells: Bool = true) async throws -> PaywallModel {
        let model = PaywallModel(reason, context: .coaching, services: try await app(scenario, store: store, sells: sells))
        await model.load()
        return model
    }

    @Test func buying() async throws {
        let model = try await model("non-member")
        #expect(model.page == .offers)
        #expect(model.notice?.text == "Coaching needs a membership.")
        #expect(model.offer?.button == "Start 7-Day Free Trial")
        model.plan = .lifetime
        #expect(model.offer?.button == "Get Lifetime Access")
        model.plan = .yearly
        await model.buy()
        #expect(model.page == .welcome)
        #expect(model.isMember)
    }

    @Test(arguments: [
        (FixtureStore.Behaviour.fails, "Payment didn’t go through. You weren’t charged.", nil),
        (.pending, "Waiting for approval. Your membership starts once it’s approved.", nil),
        (.offline, "Couldn’t reach the App Store. Check your connection and try again.", nil),
        (.cancels, "Coaching needs a membership.", nil),
    ] as [(FixtureStore.Behaviour, String, PaywallModel.Notice.Help?)])
    func otherEnds(_ behaviour: FixtureStore.Behaviour, _ words: String, _ help: PaywallModel.Notice.Help?) async throws {
        let model = try await model("non-member", store: FixtureStore(behaviour, pause: .zero))
        await model.buy()
        #expect(model.notice?.text == words)
        #expect(model.notice?.help == help)
        #expect(model.page == .offers)
        #expect(!model.isMember)
    }

    @Test func paidButNotActivated() async throws {
        let model = try await model("errors", .expired, store: FixtureStore(pause: .zero))
        guard model.page == .offers else { return }
        for _ in 0..<4 { await model.buy() }
        #expect(model.notice?.text == "Your payment went through. We’re activating your membership.")
        #expect(model.notice?.help == .checkAgain)
    }

    @Test func nothingToRestore() async throws {
        let model = try await model("non-member")
        await model.restore()
        #expect(model.notice?.text == "No purchases to restore.")
    }

    /// ARCHITECTURE R11
    @Test func theSwitchHidesPricesAndButtons() async throws {
        let model = try await model("non-member", sells: false)
        #expect(model.page == .closed)
        #expect(model.offer == nil)
    }

    @Test func aPauseIsResumedNotBought() async throws {
        let model = try await model("paused", .paused)
        #expect(model.page == .elsewhere)
        #expect(model.notice?.help == .openMembership)
    }

    /// ARCHITECTURE R11: no word of buying where nothing is for sale.
    @Test func aClosedStorePromisesNothing() async throws {
        for (scenario, reason) in [("lapsed", PaywallReason.expired), ("lapsed", .paymentFailed)] {
            let model = try await model(scenario, reason, sells: false)
            let text = try #require(model.notice?.text)
            #expect(model.page == .closed)
            for word in ["Renew", "start it again", "$", "buy"] { #expect(!text.contains(word), "\(text)") }
        }
    }

    @Test func theEndHasItsDay() async throws {
        #expect(try await model("lapsed", .expired).notice?.text == "Your membership ended on 19 Dec 2026. Renew to pick up where you left off.")
    }

    @Test func aMemberIsWelcomed() async throws {
        #expect(try await model("member-default").page == .welcome)
    }

    /// The words for the card in place never name a trial that the store does not give.
    @Test func wordsForOtherScreens() {
        #expect(PaywallWords(.trialAvailable, trialDays: 7).title == "Start your free trial")
        #expect(!PaywallWords(.trialAvailable).message.contains("free"))
        #expect(PaywallWords(.expired, part: "asking the coach").message.hasPrefix("Renew to keep asking the coach."))
        #expect(PaywallWords(.paused).button == "Resume Membership")
    }
}

@MainActor
@Suite("Membership screen")
struct MembershipModelTests {
    @Test func cancelling() async throws {
        let model = MembershipModel(try await app("member-default"))
        await model.load()
        model.startCancelling()
        let cancel = try #require(model.cancelling)
        #expect(cancel.page == .offer)
        #expect(cancel.step == "Step 1 of 2")
        #expect(cancel.pauseMonth == "January")
        #expect(cancel.pauseEnd == "5 Feb")
        cancel.goOn()
        #expect(cancel.page == .reason)
        await cancel.confirm()
        #expect(cancel.page == .reason, "A reason is needed.")
        cancel.feedback = .unused
        await cancel.confirm()
        #expect(cancel.page == .done)
        #expect(model.view?.state == .cancelling, "The screen below has the change at once.")
        #expect(model.copy?.main == .resume)
    }

    @Test func aPauseInstead() async throws {
        let model = MembershipModel(try await app("member-default"))
        await model.load()
        model.startCancelling()
        await model.cancelling?.pause()
        #expect(model.cancelling?.page == .paused)
        #expect(model.view?.state == .paused)
    }

    @Test func aTrialHasNoPause() async throws {
        let model = MembershipModel(try await app("trial"))
        await model.load()
        model.startCancelling()
        #expect(model.cancelling?.page == .trial)
        #expect(model.cancelling?.title == "Cancel Your Trial?")
    }

    @Test func aRefusalChangesNothing() async throws {
        let model = MembershipModel(try await app("store-member-ios"))
        await model.load()
        let before = model.view
        await model.run(.resume)
        #expect(model.notice?.isGood == false)
        #expect(model.view == before)
        #expect(model.running == nil)
    }

    @Test func resuming() async throws {
        let model = MembershipModel(try await app("paused"))
        await model.load()
        await model.run(.resumeNow)
        #expect(model.notice?.isGood == true)
        #expect(model.view?.state != .paused)
    }

    @Test func aServerThatDoesNotAnswer() async throws {
        let model = MembershipModel(try await app("errors"))
        await model.load()
        guard case .failed(let words) = model.state else {
            Issue.record("shown")
            return
        }
        #expect(words.hasSuffix("Your plan is not affected."))
    }
}

@MainActor
@Suite("Payment notice")
struct PaymentNoticeTests {
    private func entitlement(_ state: PaymentIssue.State, _ manager: MembershipManager? = nil) -> (Entitlement, PaymentIssue) {
        let issue = PaymentIssue(state: state, accessEndsAt: .now, accessEndsAtLabel: "Dec 27")
        return (
            Entitlement(
                state: .grace, member: true, entitled: true, trial: TrialState(active: false, used: true, eligible: false), paymentIssue: issue,
                managedBy: manager), issue
        )
    }

    @Test func words() {
        let (web, banner) = entitlement(.banner)
        #expect(PaymentNotice.text(web, banner) == "Your last payment failed. You keep access until Dec 27.")
        #expect(PaymentNotice.button(web, banner, true) == "See Membership")
        let (ended, expired) = entitlement(.expired)
        #expect(PaymentNotice.button(ended, expired, true) == "Renew Membership")
        #expect(PaymentNotice.button(ended, expired, false) == "See Membership", "Nothing is sold with the switch off.")
        let (store, held) = entitlement(.expired, .appStore)
        #expect(PaymentNotice.text(store, held) == "Your membership is on hold. Update your payment method in the App Store.")
        #expect(PaymentNotice.button(store, held, true) == "See Membership")
    }
}

@MainActor
@Suite("Set-up after Not Now")
struct SetupFinisherTests {
    @Test func aLaterPurchaseFinishesIt() async throws {
        var config = AppConfig.placeholder
        config.storePurchasesEnabled = true
        let data = try FixtureData("non-member", config: config, speed: 0)
        await data.started()
        let app = AppServices(data, config: config, store: FixtureStore(pause: .zero))
        let ref = try #require(app.session.me?.user.ref)
        #expect(app.prefs.device.planDeclinedBy.contains(ref))
        SetupFinisher(app).follow()
        func sent() -> Int { data.transport.requests.count { $0.contains("PATCH") && $0.contains("/api/me/onboarding") } }
        try await Task.sleep(for: .milliseconds(50))
        #expect(sent() == 0, "Not a member yet.")
        #expect(await app.purchases.buy(.monthly, from: .paywall) == .active)
        for _ in 0..<200 where sent() == 0 { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(50))
        #expect(sent() == 1, "Once.")
        // The recorded answer still says "not done": the session follows the server.
        #expect(app.session.me?.onboarding?.done == false)
    }
}
