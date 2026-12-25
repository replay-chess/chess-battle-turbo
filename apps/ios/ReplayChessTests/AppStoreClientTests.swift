import Foundation
import RCData
import StoreKitTest
import Testing

/// The real StoreKit code against Xcode's store on this machine: no Apple account, no money.
///
/// On a simulator that never had the app the first run finds no products at all, and every test here fails: the test store is
/// there from the second run on. Run it again before you look for a mistake.
@Suite("App Store client", .serialized)
struct AppStoreClientTests {
    private let session: SKTestSession
    private let store: AppStoreClient
    private let account = UUID()

    init() throws {
        let ios = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        session = try SKTestSession(contentsOf: ios.appending(path: "Config/ReplayChess.storekit"))
        session.resetToDefaultState()
        session.clearTransactions()
        session.disableDialogs = true
        store = AppStoreClient(bundleID: try #require(Bundle.main.bundleIdentifier))
    }

    @Test("three plans, the price as the store writes it, and the free week")
    func products() async throws {
        let products = try await store.products()
        try #require(products.count == 3)
        #expect(products.map(\.plan) == [.monthly, .yearly, .lifetime])
        #expect(products.map(\.price) == ["$5.00", "$50.00", "$200.00"])
        #expect(products.map(\.trialDays) == [7, 7, nil])
        #expect(products[1].monthlyPrice == "$4.17")
    }

    @Test("a purchase carries the person's token, stays open until the server has it, and uses up the trial")
    func buying() async throws {
        _ = try await store.products()
        guard case .bought(let bought) = try await store.buy(.monthly, for: account) else {
            Issue.record("not bought")
            return
        }
        #expect(bought.plan == .monthly)
        #expect(bought.accountToken == account)
        #expect(bought.signed.split(separator: ".").count == 3, "What the server reads is Apple's signed form.")
        #expect(await first(store.unfinished())?.id == bought.id)
        #expect(await store.owned().map(\.id) == [bought.id])

        await store.finish(bought)
        #expect(session.allTransactions().allSatisfy { $0.state == .purchased })
        #expect(await store.owned().map(\.id) == [bought.id], "Finished is not gone.")
        #expect(try await store.products().map(\.trialDays) == [nil, nil, nil], "One trial in the group.")
    }

    @Test("Ask to Buy waits, and an approval arrives by itself")
    func askToBuy() async throws {
        session.askToBuyEnabled = true
        defer { session.askToBuyEnabled = false }
        #expect(try await store.buy(.lifetime, for: account) == .pending)
        #expect(await store.owned().isEmpty)
        let arrival = Task { await first(store.unfinished()) }
        try await Task.sleep(for: .milliseconds(300))
        try session.approveAskToBuyTransaction(identifier: try #require(session.allTransactions().first).identifier)
        let approved = await arrival.value
        #expect(approved?.plan == .lifetime)
        #expect(approved?.accountToken == account)
    }

    @Test("a refund takes the plan away")
    func refund() async throws {
        guard case .bought(let bought) = try await store.buy(.lifetime, for: account) else {
            Issue.record("not bought")
            return
        }
        await store.finish(bought)
        #expect(await store.owned().count == 1)
        try session.refundTransaction(identifier: UInt(bought.id))
        #expect(try await until { await store.owned().isEmpty })
    }

    @Test("an expired subscription is not owned")
    func expiry() async throws {
        guard case .bought(let bought) = try await store.buy(.yearly, for: account) else {
            Issue.record("not bought")
            return
        }
        await store.finish(bought)
        try session.disableAutoRenewForTransaction(identifier: UInt(bought.id))
        try session.expireSubscription(productIdentifier: try #require(session.allTransactions().first).productIdentifier)
        #expect(try await until { await store.owned().isEmpty })
    }

    @Test("a refused payment is a failure, not a purchase")
    func failure() async throws {
        try await session.setSimulatedError(.generic(.networkError(URLError(.notConnectedToInternet))), forAPI: .purchase)
        await #expect(throws: StoreError.offline) { _ = try await store.buy(.monthly, for: account) }
        try await session.setSimulatedError(nil, forAPI: .purchase)
        #expect(await store.owned().isEmpty)
    }

    // MARK: Help

    private func first(_ stream: AsyncStream<StoreTransaction>) async -> StoreTransaction? {
        await withTaskGroup(of: StoreTransaction?.self) { group in
            group.addTask { await stream.first { _ in true } }
            group.addTask {
                try? await Task.sleep(for: .seconds(10))
                return nil
            }
            defer { group.cancelAll() }
            return await group.next() ?? nil
        }
    }

    private func until(_ isTrue: () async -> Bool) async throws -> Bool {
        for _ in 0..<100 {
            if await isTrue() { return true }
            try await Task.sleep(for: .milliseconds(100))
        }
        return false
    }
}
