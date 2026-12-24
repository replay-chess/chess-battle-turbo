import Foundation

/// The three things that are sold (docs/native/analysis/02 §9.4). Monthly and yearly are one subscription group.
public enum StorePlan: String, CaseIterable, Codable, Hashable, Sendable {
    case monthly, yearly, lifetime

    /// "tech.playchess.app.coaching.monthly": the names in App Store Connect and in `ReplayChess.storekit`.
    public func productID(bundleID: String) -> String { "\(bundleID).coaching.\(rawValue)" }

    public init?(productID: String) {
        guard let name = productID.split(separator: ".").last, productID.contains(".coaching.") else { return nil }
        self.init(rawValue: String(name))
    }

    /// It renews by itself.
    public var renews: Bool { self != .lifetime }
}

/// A plan as this person's App Store sells it. Every price is the store's own text (ARCHITECTURE R29).
public struct StoreProduct: Hashable, Sendable {
    public var plan: StorePlan
    /// "$5.00", "5,99 €"
    public var price: String
    public var amount: Decimal
    /// A yearly price divided by twelve, in the store's own form.
    public var monthlyPrice: String?
    /// The free days that the App Store gives this Apple account. Nil: none, or used already.
    public var trialDays: Int?

    public init(plan: StorePlan, price: String, amount: Decimal, monthlyPrice: String? = nil, trialDays: Int? = nil) {
        self.plan = plan
        self.price = price
        self.amount = amount
        self.monthlyPrice = monthlyPrice
        self.trialDays = trialDays
    }
}

/// A purchase, signed by Apple.
public struct StoreTransaction: Hashable, Sendable {
    public var id: UInt64
    public var plan: StorePlan?
    /// Whom the app bought it for. Nil when it was not bought inside the app.
    public var accountToken: UUID?
    /// What the server checks.
    public var signed: String

    public init(id: UInt64, plan: StorePlan?, accountToken: UUID?, signed: String) {
        self.id = id
        self.plan = plan
        self.accountToken = accountToken
        self.signed = signed
    }
}

public enum StoreOutcome: Hashable, Sendable {
    case bought(StoreTransaction)
    /// Somebody else must agree first (Ask to Buy), or the bank wants a confirmation.
    case pending
    case cancelled
}

public enum StoreError: Error, Hashable, Sendable {
    /// The store does not know the product, or sells nothing on this device.
    case unavailable
    /// Purchases are switched off in Screen Time.
    case notAllowed
    case offline
    case cancelled
    case failed
}

/// The App Store. `AppStoreClient` is the real one; fixture mode and tests use `FixtureStore`.
public protocol StoreClient: Sendable {
    /// In the order of `StorePlan.allCases`. Empty when the store knows none of them.
    func products() async throws(StoreError) -> [StoreProduct]
    func buy(_ plan: StorePlan, for account: UUID) async throws(StoreError) -> StoreOutcome
    /// Purchases that nobody finished yet, then every new one: an approval, a renewal, a purchase on another device.
    func unfinished() -> AsyncStream<StoreTransaction>
    /// What this Apple account owns now.
    func owned() async -> [StoreTransaction]
    /// Asks the App Store again; the person may have to sign in there.
    func sync() async throws(StoreError)
    /// Only after the server has recorded it.
    func finish(_ transaction: StoreTransaction) async
}

/// Sells nothing: previews, tests, and services without a store.
public struct UnavailableStore: StoreClient {
    public init() {}
    public func products() async throws(StoreError) -> [StoreProduct] { [] }
    public func buy(_ plan: StorePlan, for account: UUID) async throws(StoreError) -> StoreOutcome { throw .unavailable }
    public func unfinished() -> AsyncStream<StoreTransaction> { AsyncStream { $0.finish() } }
    public func owned() async -> [StoreTransaction] { [] }
    public func sync() async throws(StoreError) { throw .unavailable }
    public func finish(_ transaction: StoreTransaction) async {}
}
