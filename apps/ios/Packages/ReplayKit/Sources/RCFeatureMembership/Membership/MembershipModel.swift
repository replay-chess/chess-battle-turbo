import Foundation
import Observation
import RCData

/// The membership (PR14), and what a membership from the website may change here (PR15).
@MainActor @Observable
final class MembershipModel {
    enum State: Hashable {
        case loading
        case shown(MembershipView)
        case failed(String)
    }

    private(set) var state = State.loading
    /// The button that is working.
    private(set) var running: MembershipCopy.Action?
    /// One sentence at the bottom of the screen.
    var notice: Notice?
    /// The sheet for leaving or pausing.
    var cancelling: CancelModel? { didSet { if let cancelling { lastCancel = cancelling } } }
    /// Also while the sheet leaves, so that its title does not change on the way out.
    private var lastCancel: CancelModel?
    var sheetTitle: String { lastCancel?.step ?? "Membership" }

    struct Notice: Hashable {
        var text: String
        var isGood: Bool
    }

    private let services: AppServices

    init(_ services: AppServices) { self.services = services }

    var purchases: PurchaseCenter { services.purchases }
    var zone: TimeZone { services.session.me?.user.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current }
    var now: Date { Date(timeIntervalSince1970: services.clock.nowMs / 1000) }
    var entitlement: Entitlement? { services.session.me?.entitlement }
    var email: String? { services.session.me?.user.email }

    var view: MembershipView? { if case .shown(let view) = state { view } else { nil } }

    var copy: MembershipCopy? {
        view.map { MembershipCopy($0, offers: purchases.isOpen, products: purchases.products, now: now, zone: zone) }
    }

    func load() async {
        if view == nil, let stored = await services.api.cached(.membership()) { state = .shown(stored.value) }
        async let plans: Void = loadPlans()
        do throws(APIError) { state = .shown(try await services.api.value(.membership())) } catch { failed(error) }
        await plans
    }

    /// The store's price of a store membership.
    private func loadPlans() async {
        guard purchases.isOpen, purchases.products.isEmpty else { return }
        await purchases.load()
    }

    /// Pull to refresh: the payment provider, or the App Store, is asked again.
    func refresh() async {
        if entitlement?.managedBy == .appStore { await purchases.recheck() }
        do throws(APIError) {
            let answer = try await services.api.value(.refreshBilling())
            services.session.update { $0.entitlement = answer.entitlement }
            if let membership = answer.membership { return state = .shown(membership) }
        } catch where error.code == .cancelled { return } catch {}
        do throws(APIError) { state = .shown(try await services.api.value(.membership())) } catch { failed(error) }
    }

    private func failed(_ error: APIError) {
        guard error.code != .cancelled else { return }
        if view == nil {
            state = .failed(error.isConnectivity ? "Check your connection and try again. Your plan is not affected." : "Request failed. Your plan is not affected.")
        }
    }

    // MARK: Buttons

    /// Those that change something at once. The others open a page or a sheet.
    func run(_ action: MembershipCopy.Action) async {
        guard running == nil else { return }
        running = action
        defer { running = nil }
        do throws(APIError) {
            let membership: MembershipView
            switch action {
            case .keepTrial, .resume: membership = try await services.api.value(.resumeMembership(.cancellation)).membership
            case .cancelPause, .resumeNow: membership = try await services.api.value(.resumeMembership(.pause)).membership
            case .keepYearly: membership = try await services.api.value(.cancelPlanChange()).membership
            default: return
            }
            await took(membership)
            notice = Notice(text: words(for: action, membership), isGood: true)
        } catch { notice = Notice(text: Self.words(for: error), isGood: false) }
    }

    /// The server's new state, also for the rest of the app.
    func took(_ membership: MembershipView) async {
        state = .shown(membership)
        try? await services.session.refresh()
    }

    private func words(for action: MembershipCopy.Action, _ membership: MembershipView) -> String {
        let end = membership.periodEnd?.membershipDay(zone)
        switch action {
        case .keepTrial: return (membership.trial.endsAt?.membershipDay(zone)).map { "Trial kept. The first charge is on \($0)." } ?? "Trial kept."
        case .resume: return end.map { "Membership resumed. Renews \($0)." } ?? "Membership resumed."
        case .keepYearly: return "You stay on yearly."
        case .cancelPause: return end.map { "Pause cancelled. Renews \($0)." } ?? "Pause cancelled."
        default: return end.map { "Membership resumed. Your next charge stays on \($0)." } ?? "Membership resumed."
        }
    }

    static func words(for error: APIError) -> String {
        if error.isConnectivity { return "Couldn’t reach the server. Nothing changed." }
        // The server's own words for a reason it knows; everything else is one sentence.
        return error.code == .conflict || error.code == .notFound ? error.message : "Request failed. Nothing changed."
    }

    func startCancelling() {
        guard let view else { return }
        cancelling = CancelModel(view, services: services) { [weak self] in await self?.took($0) }
    }

    // MARK: The store

    func restore() async {
        let answer = await purchases.restore()
        switch answer {
        case .active:
            notice = Notice(text: "Your membership is active.", isGood: true)
            await load()
        case .cancelled: break
        case .besideOther:
            notice = Notice(text: answer.message ?? "", isGood: false)
            await load()
        default: notice = answer.message.map { Notice(text: $0, isGood: answer == .nothingToRestore) }
        }
    }

    func checkAgain() async { if await purchases.checkAgain() == .active { await load() } }
}

/// Leaving, in at most three pages: what one loses or a pause instead, the reason, and what happens now.
@MainActor @Observable
final class CancelModel: Identifiable {
    enum Page: Hashable { case trial, offer, reason, done, paused }

    private(set) var page: Page
    var feedback: Cancellation.Feedback?
    var comment = ""
    private(set) var isWorking = false
    private(set) var problem: String?
    /// The membership after the change; nil while nothing changed.
    private(set) var changed: MembershipView?

    let view: MembershipView
    let isTrial: Bool
    let zone: TimeZone
    private let services: AppServices
    private let took: @MainActor (MembershipView) async -> Void
    private let pauseKey = String.idempotencyKey()

    /// `took`: the screen below shows the change at once, also when the sheet is swiped away.
    init(_ view: MembershipView, services: AppServices, took: @escaping @MainActor (MembershipView) async -> Void) {
        self.view = view
        self.services = services
        self.took = took
        isTrial = view.state == .trial
        zone = services.session.me?.user.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current
        page = view.state == .trial ? .trial : view.actions.pause ? .offer : .reason
    }

    /// "Step 1 of 2"; nil when the page is an answer.
    var step: String? {
        let first: Page = isTrial ? .trial : view.actions.pause ? .offer : .reason
        switch page {
        case .done, .paused: return nil
        case .reason: return first == .reason ? "Step 1 of 1" : "Step 2 of 2"
        case .trial, .offer: return "Step 1 of 2"
        }
    }

    var title: String {
        switch page {
        case .trial: "Cancel Your Trial?"
        case .offer: "Before You Cancel"
        case .reason: isTrial ? "Cancel Your Trial" : "Cancel Membership"
        case .done: isTrial ? "Trial Cancelled" : "Membership Cancelled"
        case .paused: "Membership Paused"
        }
    }

    /// The month without a charge, and the day everything comes back.
    var pauseMonth: String { (view.periodEnd ?? .now).membershipMonth(zone) }
    var pauseEnd: String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return (calendar.date(byAdding: .month, value: 1, to: view.periodEnd ?? .now) ?? .now).membershipDay(zone)
    }

    func goOn() {
        problem = nil
        page = .reason
    }

    func pause() async {
        guard !isWorking else { return }
        isWorking = true
        problem = nil
        defer { isWorking = false }
        do throws(APIError) {
            let membership = try await services.api.value(.pauseMembership(key: pauseKey)).membership
            changed = membership
            page = .paused
            await took(membership)
        } catch { problem = Self.pauseWords(error) }
    }

    func confirm() async {
        guard !isWorking, let feedback else { return }
        isWorking = true
        problem = nil
        defer { isWorking = false }
        let words = comment.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = Cancellation(feedback: feedback, comment: words.isEmpty ? nil : String(words.prefix(1000)), offerShown: isTrial || !view.actions.pause ? .none : .pause)
        do throws(APIError) {
            let membership = try await services.api.value(.cancelMembership(body)).membership
            changed = membership
            page = .done
            await took(membership)
        } catch {
            problem =
                error.code == .conflict
                ? error.message
                : error.isConnectivity ? "Couldn’t reach the server. You are still a member and nothing changed." : "Request failed. You are still a member and nothing changed."
        }
    }

    private static func pauseWords(_ error: APIError) -> String {
        switch error.reason {
        case "trial_active": "A trial can’t be paused."
        case "already_cancelling": "Resume your membership before pausing it."
        case "already_paused": "Your membership is already paused."
        case "paused_recently": "You can pause once a year."
        case "not_active": "Only an active membership can be paused."
        default: error.isConnectivity ? "Couldn’t reach the server. Nothing changed." : "Request failed. Nothing changed."
        }
    }
}

extension Cancellation.Feedback {
    static let offered: [Cancellation.Feedback] = [
        .tooExpensive, .missingFeatures, .switchedService, .unused, .customerService, .lowQuality, .tooComplex, .other,
    ]

    var title: String {
        switch self {
        case .tooExpensive: "Too expensive"
        case .missingFeatures: "Missing features I need"
        case .switchedService: "Switched to another service"
        case .unused: "I don’t use it enough"
        case .customerService: "Customer service"
        case .lowQuality: "Quality was not what I expected"
        case .tooComplex: "Too complicated"
        case .other: "Other"
        }
    }
}
