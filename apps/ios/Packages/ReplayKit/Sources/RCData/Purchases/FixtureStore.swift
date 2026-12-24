#if DEBUG
import Foundation

/// The store of fixture mode and of tests: the products of `apps/ios/Config/ReplayChess.storekit`, no payment.
public final class FixtureStore: StoreClient {
    /// What happens on "buy" and "restore"; `RC_STORE` chooses it for a run of the app.
    public enum Behaviour: String, CaseIterable, Sendable {
        case buys
        /// The Apple account has used its free trial.
        case noTrial = "notrial"
        case pending, cancels, fails, empty, offline
        /// "Restore" finds a purchase for another account.
        case other
    }

    public static let products = [
        StoreProduct(plan: .monthly, price: "$5.00", amount: 5, trialDays: 7),
        StoreProduct(plan: .yearly, price: "$50.00", amount: 50, monthlyPrice: "$4.17", trialDays: 7),
        StoreProduct(plan: .lifetime, price: "$200.00", amount: 200),
    ]

    private let behaviour: Behaviour
    private let pause: Duration
    private let state: Lock
    private let changes = Broadcast<StoreTransaction>()

    public init(_ behaviour: Behaviour = .buys, pause: Duration = .milliseconds(500), owned: [StoreTransaction] = []) {
        self.behaviour = behaviour
        self.pause = pause
        state = Lock(owned)
    }

    /// The ids that the app finished, in order.
    public var finished: [UInt64] { state.read { $0.finished } }

    public func products() async throws(StoreError) -> [StoreProduct] {
        try? await Task.sleep(for: pause / 2)
        switch behaviour {
        case .empty: return []
        case .offline: throw .offline
        case .noTrial: return Self.products.map { var product = $0; product.trialDays = nil; return product }
        default: return Self.products
        }
    }

    public func buy(_ plan: StorePlan, for account: UUID) async throws(StoreError) -> StoreOutcome {
        try? await Task.sleep(for: pause)
        switch behaviour {
        case .pending: return .pending
        case .cancels: return .cancelled
        case .fails: throw .failed
        case .offline: throw .offline
        case .buys, .noTrial, .empty, .other:
            let bought = StoreTransaction(id: UInt64(state.read { $0.owned.count + 1 }), plan: plan, accountToken: account, signed: "fixture.\(plan.rawValue)")
            state.change { $0.owned.append(bought) }
            return .bought(bought)
        }
    }

    public func unfinished() -> AsyncStream<StoreTransaction> { changes.stream() }

    /// A purchase arrives from outside: an approval, another device.
    public func arrive(_ transaction: StoreTransaction) { changes.send(transaction) }

    public func owned() async -> [StoreTransaction] {
        if behaviour == .other { return [StoreTransaction(id: 9, plan: .yearly, accountToken: UUID(), signed: "fixture.other")] }
        return state.read { $0.owned }
    }

    public func sync() async throws(StoreError) {
        try? await Task.sleep(for: pause)
        if behaviour == .offline { throw .offline }
    }

    public func finish(_ transaction: StoreTransaction) async { state.change { $0.finished.append(transaction.id) } }

    private final class Lock: @unchecked Sendable {
        struct Values { var owned: [StoreTransaction]; var finished: [UInt64] = [] }
        private let lock = NSLock()
        private var values: Values
        init(_ owned: [StoreTransaction]) { values = Values(owned: owned) }
        func read<T>(_ body: (Values) -> T) -> T { lock.withLock { body(values) } }
        func change(_ body: (inout Values) -> Void) { lock.withLock { body(&values) } }
    }
}
#endif
