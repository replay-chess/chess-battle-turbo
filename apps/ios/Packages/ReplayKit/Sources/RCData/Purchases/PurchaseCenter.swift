import Foundation
import Observation

/// Buys, restores and unlocks (docs/native/analysis/02 §9.4). One for the whole app: `services.purchases`.
///
/// The server decides what a purchase is worth: the store's signed transaction goes there, the answer's entitlement goes
/// into the session, and only then the transaction is finished. A purchase whose answer got lost is sent again at the next
/// launch, at the next sign-in and with "Check Again".
@MainActor @Observable
public final class PurchaseCenter {
    public enum Offers: Hashable, Sendable {
        case loading
        case ready([StoreProduct])
        /// The store does not answer, or it sells nothing here.
        case unavailable
    }

    public enum Activity: Hashable, Sendable {
        case none
        case buying(StorePlan)
        case restoring
        /// Paid; the server is asked.
        case activating
    }

    public enum Answer: Hashable, Sendable {
        /// A member now.
        case active
        /// Bought, but another membership of this person runs as well: they pay twice.
        case besideOther(web: Bool)
        /// Ask to Buy, or a bank that wants a confirmation. The membership starts by itself later.
        case waitingForApproval
        case cancelled
        /// Paid, but the server has not taken it yet.
        case notActivated
        /// The purchase belongs to another ReplayChess account.
        case otherAccount
        case nothingToRestore
        /// Purchases are switched off on this device.
        case notAllowed
        case offline
        case unavailable
        case failed
    }

    public private(set) var offers = Offers.loading
    public private(set) var activity = Activity.none
    /// Somebody has to approve a purchase that was asked for since the app started.
    public private(set) var isWaitingForApproval = false
    /// Paid, and the server could not be reached or refused for now.
    public private(set) var hasUnsentPurchase = false

    private let isEnabled: Bool
    private let store: any StoreClient
    private let api: any APIClientProtocol
    private let session: any SessionStoreProtocol
    private let analytics: any AnalyticsProtocol
    private let unlocked: @MainActor () async -> Void
    /// The server wants a newer signature of the store than the one that is waiting.
    private var needsFreshCopy = false
    private var waiting: [UInt64: StoreTransaction] = [:]
    private var listener: Task<Void, Never>?
    private var person: String?

    /// `unlocked`: what waited for a membership goes out.
    public init(
        isEnabled: Bool, store: any StoreClient, api: any APIClientProtocol, session: any SessionStoreProtocol,
        analytics: any AnalyticsProtocol = NoAnalytics(), unlocked: @escaping @MainActor () async -> Void = {}
    ) {
        self.isEnabled = isEnabled
        self.store = store
        self.api = api
        self.session = session
        self.analytics = analytics
        self.unlocked = unlocked
    }

    /// False hides every price and every buy button (ARCHITECTURE R11): the build's switch, and the server's, which gives
    /// no account token while it takes no purchases.
    public var isOpen: Bool { isEnabled && accountToken != nil }

    private var accountToken: UUID? { session.me?.user.storeToken.flatMap(UUID.init(uuidString:)) }

    // MARK: Launch

    /// Listens to the store from now on. Call it once, at launch.
    public func start() {
        guard isEnabled, listener == nil else { return }
        listener = Task { [weak self, store] in
            for await transaction in store.unfinished() {
                guard let self else { return }
                waiting[transaction.id] = transaction
                await sendWaiting()
            }
        }
        followSession()
    }

    /// Whoever signs in gets the purchases that were made for them.
    private func followSession() {
        let next = withObservationTracking { session.me?.user.storeToken } onChange: { [weak self] in
            Task { @MainActor in self?.followSession() }
        }
        guard next != person else { return }
        person = next
        isWaitingForApproval = false
        hasUnsentPurchase = false
        if next != nil, !waiting.isEmpty { Task { await sendWaiting() } }
    }

    // MARK: The products

    public func load() async {
        guard isEnabled else { return offers = .unavailable }
        if case .ready = offers {} else { offers = .loading }
        do throws(StoreError) {
            let products = try await store.products()
            offers = products.isEmpty ? .unavailable : .ready(products)
        } catch {
            if case .ready = offers { return }
            offers = .unavailable
        }
    }

    public var products: [StoreProduct] { if case .ready(let products) = offers { products } else { [] } }

    // MARK: Buying

    /// Where the person was: the `source` of the web's checkout events.
    public enum Source: String, Sendable { case onboarding, paywall, renew }

    public func buy(_ plan: StorePlan, from source: Source) async -> Answer {
        guard activity == .none else { return .cancelled }
        guard isOpen, let accountToken else { return .unavailable }
        activity = .buying(plan)
        defer { activity = .none }
        let isTrial = products.first { $0.plan == plan }?.trialDays != nil
        analytics.capture(
            "checkout_started", ["source": .string(source.rawValue), "plan": .string(plan.rawValue), "is_trial": .bool(isTrial)])
        let outcome: StoreOutcome
        do throws(StoreError) { outcome = try await store.buy(plan, for: accountToken) } catch { return Self.answer(error) }
        switch outcome {
        case .cancelled: return .cancelled
        case .pending:
            isWaitingForApproval = self.accountToken == accountToken
            return .waitingForApproval
        case .bought(let transaction):
            activity = .activating
            waiting[transaction.id] = transaction
            return await send(transaction)
        }
    }

    public func restore() async -> Answer {
        guard activity == .none else { return .cancelled }
        guard isOpen, let accountToken else { return .unavailable }
        activity = .restoring
        defer { activity = .none }
        return await sendOwned(for: accountToken)
    }

    /// Asks the store again and shows the server what this Apple account owns.
    private func sendOwned(for accountToken: UUID) async -> Answer {
        do throws(StoreError) { try await store.sync() } catch { return Self.answer(error) }
        let owned = await store.owned()
        guard !owned.isEmpty else { return .nothingToRestore }
        let mine = owned.filter { $0.accountToken == nil || $0.accountToken == accountToken }
        guard !mine.isEmpty else { return .otherAccount }
        var last = Answer.nothingToRestore
        for transaction in mine {
            last = await send(transaction)
            if last == .active { break }
        }
        return last
    }

    /// "Check Again" after a purchase that the server has not taken yet.
    public func checkAgain() async -> Answer {
        guard activity == .none else { return .cancelled }
        activity = .activating
        defer { activity = .none }
        if needsFreshCopy, let accountToken {
            needsFreshCopy = false
            return await sendOwned(for: accountToken)
        }
        if let transaction = waiting.values.first(where: isMine) { return await send(transaction) }
        guard (try? await session.refresh()) != nil else { return .notActivated }
        return session.me?.entitlement.entitled == true ? .active : .notActivated
    }

    /// Shows the server what this Apple account owns, without asking the person anything: after the App Store's own sheet, or
    /// when the state on the screen may be old.
    public func recheck() async {
        guard isOpen, activity == .none else { return }
        for transaction in await store.owned() where isMine(transaction) { _ = await send(transaction) }
    }

    private func isMine(_ transaction: StoreTransaction) -> Bool {
        transaction.accountToken == nil || transaction.accountToken == accountToken
    }

    private func sendWaiting() async {
        guard accountToken != nil else { return }
        for transaction in waiting.values.sorted(by: { $0.id < $1.id }) where isMine(transaction) { _ = await send(transaction) }
    }

    // MARK: The server

    /// Every answer may come after a sign-out, and then it says nothing about whoever is there now. The purchase of the
    /// person who left waits for them.
    private func send(_ transaction: StoreTransaction) async -> Answer {
        guard let buyer = accountToken, isMine(transaction) else { return .cancelled }
        let answer: StorePurchase
        do throws(APIError) { answer = try await api.value(.applePurchase(signedTransaction: transaction.signed)) } catch {
            return accountToken == buyer ? refused(transaction, error) : .cancelled
        }
        waiting[transaction.id] = nil
        await store.finish(transaction)
        guard accountToken == buyer else { return .cancelled }
        hasUnsentPurchase = false
        isWaitingForApproval = false
        await unlock(answer.entitlement, for: buyer)
        switch answer.purchase.result {
        case .applied, .unknown: return answer.entitlement.entitled ? .active : .nothingToRestore
        case .besideWeb: return .besideOther(web: true)
        case .besideStore: return .besideOther(web: false)
        case .pending: return .waitingForApproval
        case .notActive: return .nothingToRestore
        }
    }

    private func refused(_ transaction: StoreTransaction, _ error: APIError) -> Answer {
        switch (error.code, error.reason) {
        case (.conflict, "purchase_in_use"), (.conflict, "purchase_unbound"):
            waiting[transaction.id] = nil
            hasUnsentPurchase = false
            return .otherAccount
        case (.conflict, "purchase_stale"):
            waiting[transaction.id] = nil
            needsFreshCopy = true
            hasUnsentPurchase = true
            return .notActivated
        case (.validationFailed, _):
            // Not ours, or of the other environment. It stays unfinished: Apple keeps it, and support can look at it.
            waiting[transaction.id] = nil
            analytics.report(error, context: "store_purchase")
            hasUnsentPurchase = true
            return .notActivated
        default:
            hasUnsentPurchase = true
            return .notActivated
        }
    }

    private func unlock(_ entitlement: Entitlement, for buyer: UUID) async {
        session.update { $0.entitlement = entitlement }
        try? await session.refresh()
        guard accountToken == buyer else { return }
        // A copy of the server that is a moment behind must not take the membership away again.
        if entitlement.entitled, session.me?.entitlement.entitled == false { session.update { $0.entitlement = entitlement } }
        if entitlement.entitled { await unlocked() }
    }

    private static func answer(_ error: StoreError) -> Answer {
        switch error {
        case .cancelled: .cancelled
        case .notAllowed: .notAllowed
        case .offline: .offline
        case .unavailable: .unavailable
        case .failed: .failed
        }
    }
}

extension PurchaseCenter.Answer {
    /// What the person reads; nil when nothing has to be said.
    public var message: String? {
        switch self {
        case .active, .cancelled: nil
        case .besideOther(let web):
            web
                ? "You also have a membership from another place, and both are charged. Cancel one of them."
                : "You also have a membership in another store, and both are charged. Cancel one of them."
        case .waitingForApproval: "Waiting for approval. Your membership starts once it’s approved."
        case .notActivated: "Your payment went through. We’re activating your membership."
        case .otherAccount: "This purchase belongs to another ReplayChess account."
        case .nothingToRestore: "No purchases to restore."
        case .notAllowed: "Purchases are switched off on this device. You can allow them in Settings under Screen Time."
        case .offline: "Couldn’t reach the App Store. Check your connection and try again."
        case .unavailable: "This plan is not available right now."
        case .failed: "Payment didn’t go through. You weren’t charged."
        }
    }
}
