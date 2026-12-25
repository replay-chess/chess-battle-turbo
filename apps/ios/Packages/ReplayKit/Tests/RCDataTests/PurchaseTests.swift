import Foundation
import Testing

@testable import RCData

@MainActor
@Suite("Store purchases")
struct PurchaseTests {
    /// The app of a fixture person with a store, ready to buy.
    private func app(_ scenario: String, _ store: FixtureStore, isEnabled: Bool = true) async throws -> AppServices {
        var config = AppConfig.placeholder
        config.storePurchasesEnabled = isEnabled
        let data = try FixtureData(scenario, config: config, speed: 0)
        await data.started()
        return AppServices(data, config: config, store: store)
    }

    @Test func aPurchaseIsWorthSomethingAfterTheServerHasIt() async throws {
        let store = FixtureStore(pause: .zero)
        let app = try await app("new-user", store)
        #expect(!app.session.isMember)
        await app.purchases.load()
        #expect(app.purchases.products.map(\.plan) == [.monthly, .yearly, .lifetime])
        #expect(await app.purchases.buy(.yearly, from: .onboarding) == .active)
        #expect(app.session.isMember, "The answer's entitlement is in the session at once.")
        #expect(store.finished == [1], "Finished only after the server took it.")
        #expect(app.purchases.activity == .none)
    }

    @Test func approvalComesLater() async throws {
        let store = FixtureStore(.pending, pause: .zero)
        let app = try await app("new-user", store)
        app.purchases.start()
        #expect(await app.purchases.buy(.monthly, from: .paywall) == .waitingForApproval)
        #expect(app.purchases.isWaitingForApproval)
        #expect(!app.session.isMember)

        // The parent agreed: the store tells the app by itself.
        let token = try #require(app.session.me?.user.storeToken.flatMap(UUID.init))
        store.arrive(StoreTransaction(id: 7, plan: .monthly, accountToken: token, signed: "fixture.monthly"))
        for _ in 0..<200 where !app.session.isMember { try await Task.sleep(for: .milliseconds(10)) }
        #expect(app.session.isMember)
        #expect(!app.purchases.isWaitingForApproval)
        #expect(store.finished == [7])
    }

    @Test func somebodyElsesPurchaseIsLeftAlone() async throws {
        let store = FixtureStore(pause: .zero)
        let app = try await app("new-user", store)
        app.purchases.start()
        try await Task.sleep(for: .milliseconds(20))
        store.arrive(StoreTransaction(id: 8, plan: .monthly, accountToken: UUID(), signed: "fixture.monthly"))
        try await Task.sleep(for: .milliseconds(100))
        #expect(!app.session.isMember)
        #expect(store.finished.isEmpty)
    }

    /// The store and the server take their time, and somebody else can be signed in when they answer.
    @Test func aLateAnswerIsNotForTheNextPerson() async throws {
        let store = FixtureStore(pause: .milliseconds(60))
        let app = try await app("new-user", store)
        let buying = Task { await app.purchases.buy(.monthly, from: .paywall) }
        while app.purchases.activity == .none { await Task.yield() }
        app.session.update { $0.user.storeToken = UUID().uuidString }
        #expect(await buying.value == .cancelled)
        #expect(!app.session.isMember)
        #expect(!app.purchases.hasUnsentPurchase, "\"Your payment went through\" would be somebody else’s.")
        #expect(store.finished.isEmpty, "The purchase waits for the person who paid.")
    }

    @Test func aLateApprovalQuestionIsNotForTheNextPerson() async throws {
        let app = try await app("new-user", FixtureStore(.pending, pause: .milliseconds(60)))
        let buying = Task { await app.purchases.buy(.monthly, from: .paywall) }
        while app.purchases.activity == .none { await Task.yield() }
        app.session.update { $0.user.storeToken = UUID().uuidString }
        _ = await buying.value
        #expect(!app.purchases.isWaitingForApproval)
    }

    @Test(arguments: [
        (FixtureStore.Behaviour.cancels, PurchaseCenter.Answer.cancelled), (.fails, .failed), (.offline, .offline),
    ])
    func nothingIsBought(_ behaviour: FixtureStore.Behaviour, _ answer: PurchaseCenter.Answer) async throws {
        let app = try await app("new-user", FixtureStore(behaviour, pause: .zero))
        #expect(await app.purchases.buy(.monthly, from: .paywall) == answer)
        #expect(!app.session.isMember)
        #expect(answer == .cancelled ? answer.message == nil : answer.message != nil)
    }

    /// "errors" refuses a purchase in four ways, one after the other; the person paid, so nothing is finished.
    @Test func aRefusedPurchaseIsNotFinished() async throws {
        let store = FixtureStore(pause: .zero)
        let app = try await app("errors", store)
        var answers: [PurchaseCenter.Answer] = []
        for _ in 0..<4 { answers.append(await app.purchases.buy(.monthly, from: .paywall)) }
        #expect(answers.contains(.otherAccount))
        #expect(answers.contains(.notActivated))
        #expect(!answers.contains(.active))
        #expect(store.finished.isEmpty)
    }

    @Test func restoring() async throws {
        let empty = try await app("new-user", FixtureStore(pause: .zero))
        #expect(await empty.purchases.restore() == .nothingToRestore)

        let token = try #require(empty.session.me?.user.storeToken.flatMap(UUID.init))
        let owned = StoreTransaction(id: 3, plan: .yearly, accountToken: token, signed: "fixture.yearly")
        let mine = try await app("new-user", FixtureStore(pause: .zero, owned: [owned]))
        #expect(await mine.purchases.restore() == .active)
        #expect(mine.session.isMember)

        let other = try await app("new-user", FixtureStore(.other, pause: .zero))
        #expect(await other.purchases.restore() == .otherAccount)
        #expect(!other.session.isMember)
    }

    /// ARCHITECTURE R11: one switch hides every price and every button.
    @Test func theSwitch() async throws {
        let app = try await app("new-user", FixtureStore(pause: .zero), isEnabled: false)
        #expect(!app.purchases.isOpen)
        await app.purchases.load()
        #expect(app.purchases.offers == .unavailable)
        #expect(await app.purchases.buy(.monthly, from: .paywall) == .unavailable)
        #expect(await app.purchases.restore() == .unavailable)
    }

    @Test func aStoreWithoutProducts() async throws {
        let app = try await app("new-user", FixtureStore(.empty, pause: .zero))
        await app.purchases.load()
        #expect(app.purchases.offers == .unavailable)
    }
}

@Suite("Words of a plan")
struct StoreOfferTests {
    private let now = Date(timeIntervalSince1970: 1_798_137_000)  // 24 Dec 2026 18:30 UTC
    private let utc = TimeZone(identifier: "UTC")!

    @Test func productNames() {
        #expect(StorePlan.monthly.productID(bundleID: "tech.playchess.app") == "tech.playchess.app.coaching.monthly")
        #expect(StorePlan(productID: "tech.playchess.app.dev.coaching.lifetime") == .lifetime)
        #expect(StorePlan(productID: "tech.playchess.app.coaching.weekly") == nil)
        #expect(StorePlan(productID: "monthly") == nil)
    }

    /// A trial is named only when the store gives one (R29), and the day of the first charge stands there.
    @Test func trialAndPrice() {
        let trial = StoreOffer(StoreProduct(plan: .yearly, price: "£44.99", amount: 44.99, monthlyPrice: "£3.75", trialDays: 7), now: now, timeZone: utc)
        #expect(trial.button == "Start 7-Day Free Trial")
        #expect(trial.terms.contains("Nothing is charged today."))
        #expect(trial.terms.contains("£44.99 on 31 December, then every year"))
        #expect(trial.terms.contains("Free trials are offered by the App Store"))
        #expect(trial.note == "About £3.75 a month")

        let paid = StoreOffer(StoreProduct(plan: .monthly, price: "£4.99", amount: 4.99), now: now, timeZone: utc)
        #expect(paid.button == "Start Coaching")
        #expect(paid.terms.hasPrefix("£4.99 a month, charged to your App Store account today."))
        #expect(!paid.terms.contains("trial"))

        let once = StoreOffer(StoreProduct(plan: .lifetime, price: "£199.99", amount: 199.99), now: now, timeZone: utc)
        #expect(once.button == "Get Lifetime Access")
        #expect(once.terms.contains("never renews"))
    }

    @Test func saving() {
        #expect(StoreOffer.saving(FixtureStore.products) == "−17%")
        #expect(StoreOffer.saving([StoreProduct(plan: .yearly, price: "$50.00", amount: 50)]) == nil)
        #expect(StoreOffer.saving([StoreProduct(plan: .monthly, price: "$1.00", amount: 1), StoreProduct(plan: .yearly, price: "$12.00", amount: 12)]) == nil)
    }
}
