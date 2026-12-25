import Foundation
import StoreKit

/// StoreKit 2.
public actor AppStoreClient: StoreClient {
    private let ids: [StorePlan: String]
    private var known: [StorePlan: Product] = [:]

    public init(bundleID: String) {
        ids = Dictionary(uniqueKeysWithValues: StorePlan.allCases.map { ($0, $0.productID(bundleID: bundleID)) })
    }

    public func products() async throws(StoreError) -> [StoreProduct] {
        do {
            var found = try await Product.products(for: ids.values)
            if found.isEmpty, known.isEmpty {
                // The first question after a start can come before the store on the phone is ready: nothing, and no error.
                try? await Task.sleep(for: .seconds(1))
                found = try await Product.products(for: ids.values)
            }
            for product in found {
                if let plan = StorePlan(productID: product.id) { known[plan] = product }
            }
        } catch { throw Self.failure(error) }
        var answer: [StoreProduct] = []
        for plan in StorePlan.allCases { if let product = known[plan] { answer.append(await Self.product(plan, product)) } }
        return answer
    }

    private static func product(_ plan: StorePlan, _ product: Product) async -> StoreProduct {
        var trialDays: Int?
        if let subscription = product.subscription, let offer = subscription.introductoryOffer, offer.paymentMode == .freeTrial,
            await subscription.isEligibleForIntroOffer
        {
            trialDays = days(offer.period) * offer.periodCount
        }
        return StoreProduct(
            plan: plan, price: product.displayPrice, amount: product.price,
            monthlyPrice: plan == .yearly ? (product.price / 12).formatted(product.priceFormatStyle) : nil, trialDays: trialDays)
    }

    private static func days(_ period: Product.SubscriptionPeriod) -> Int {
        switch period.unit {
        case .day: period.value
        case .week: period.value * 7
        case .month: period.value * 30
        case .year: period.value * 365
        @unknown default: period.value
        }
    }

    public func buy(_ plan: StorePlan, for account: UUID) async throws(StoreError) -> StoreOutcome {
        guard AppStore.canMakePayments else { throw .notAllowed }
        if known[plan] == nil { _ = try await products() }
        guard let product = known[plan] else { throw .unavailable }
        do {
            switch try await product.purchase(options: [.appAccountToken(account)]) {
            case .success(let result):
                guard let bought = Self.transaction(result) else { throw StoreError.failed }
                return .bought(bought)
            case .pending: return .pending
            case .userCancelled: return .cancelled
            @unknown default: throw StoreError.failed
            }
        } catch { throw Self.failure(error) }
    }

    public nonisolated func unfinished() -> AsyncStream<StoreTransaction> {
        AsyncStream { reader in
            let task = Task {
                for await result in Transaction.unfinished { if let transaction = Self.transaction(result) { reader.yield(transaction) } }
                for await result in Transaction.updates { if let transaction = Self.transaction(result) { reader.yield(transaction) } }
                reader.finish()
            }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    public func owned() async -> [StoreTransaction] {
        var answer: [StoreTransaction] = []
        for await result in Transaction.currentEntitlements { if let transaction = Self.transaction(result) { answer.append(transaction) } }
        return answer
    }

    public func sync() async throws(StoreError) {
        do { try await AppStore.sync() } catch { throw Self.failure(error) }
    }

    public func finish(_ transaction: StoreTransaction) async {
        for await result in Transaction.unfinished {
            if case .verified(let open) = result, open.id == transaction.id { return await open.finish() }
        }
    }

    /// Nil when Apple's signature does not hold: nothing is unlocked, and the server would refuse it.
    private static func transaction(_ result: VerificationResult<Transaction>) -> StoreTransaction? {
        guard case .verified(let transaction) = result else { return nil }
        return StoreTransaction(
            id: transaction.id, plan: StorePlan(productID: transaction.productID), accountToken: transaction.appAccountToken,
            signed: result.jwsRepresentation)
    }

    private static func failure(_ error: any Error) -> StoreError {
        switch error {
        case let error as StoreError: error
        case let error as StoreKitError:
            switch error {
            case .userCancelled: .cancelled
            case .networkError: .offline
            case .notAvailableInStorefront: .unavailable
            case .notEntitled: .notAllowed
            default: .failed
            }
        case let error as Product.PurchaseError:
            switch error {
            case .productUnavailable: .unavailable
            case .purchaseNotAllowed: .notAllowed
            default: .failed
            }
        case is CancellationError: .cancelled
        case is URLError: .offline
        default: .failed
        }
    }
}
