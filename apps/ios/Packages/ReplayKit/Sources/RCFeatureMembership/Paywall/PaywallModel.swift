import Foundation
import Observation
import RCData

/// The paywall (PW1): why it is there, the plans of the store, and every way a purchase can end.
@MainActor @Observable
final class PaywallModel {
    /// Below the title; nil when there is nothing to say.
    struct Notice: Hashable {
        enum Kind { case info, good, warn, bad }
        enum Help: Hashable { case checkAgain, tryAgain, manage, openMembership }
        var text: String
        var kind: Kind
        var help: Help?
    }

    enum Page: Hashable {
        /// The plans, with a button.
        case offers
        /// Nothing is for sale here: what a membership has, and no more (ARCHITECTURE R11).
        case closed
        /// A membership that only has to be resumed, or paid in the store.
        case elsewhere
        /// Bought.
        case welcome
    }

    var plan = StorePlan.monthly { didSet { if plan != oldValue, notice?.kind == .bad { notice = nil } } }
    private(set) var notice: Notice?
    private(set) var isDone = false
    /// Nothing was bought here: the person came with a membership.
    private(set) var wasMember = false

    let reason: PaywallReason
    let context: PaywallContext
    private let services: AppServices

    init(_ reason: PaywallReason, context: PaywallContext, services: AppServices) {
        self.reason = reason
        self.context = context
        self.services = services
        notice = why
    }

    var purchases: PurchaseCenter { services.purchases }
    var isMember: Bool { services.session.isMember }
    /// There was a membership, and it is over.
    var isLapsed: Bool { !isMember && (reason == .expired || reason == .paymentFailed) }
    var isBusy: Bool { purchases.activity != .none }
    private var entitlement: Entitlement? { services.session.me?.entitlement }
    var trial: TrialState? { entitlement?.trial }

    var page: Page {
        if isDone { return .welcome }
        // The store has the membership and could not charge for it: a second one would not help.
        if reason == .paused || reason == .paymentFailed && entitlement?.managedBy == .appStore { return .elsewhere }
        return purchases.isOpen ? .offers : .closed
    }

    var offer: StoreOffer? {
        purchases.products.first { $0.plan == plan }.map {
            StoreOffer($0, now: Date(timeIntervalSince1970: services.clock.nowMs / 1000), timeZone: zone)
        }
    }

    /// The store said "Free Trial" for one of the plans.
    var trialDays: Int? { purchases.products.compactMap(\.trialDays).first }

    private var zone: TimeZone { services.session.me?.user.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current }

    /// What brought the person here.
    private var why: Notice? {
        let what = context == .tournaments ? "Tournaments need a membership." : "Coaching needs a membership."
        switch reason {
        case .trialAvailable, .trialUsed: return Notice(text: what, kind: .info)
        case .expired:
            let renew = purchases.isOpen ? " Renew to pick up where you left off." : " Your games, reviews and Mistake Bank are all still here."
            if let end = entitlement?.currentPeriodEnd, end.timeIntervalSince1970 * 1000 < services.clock.nowMs {
                return Notice(text: "Your membership ended on \(end.membershipDay(zone, isLong: true)).\(renew)", kind: .info)
            }
            return Notice(text: "Your membership has ended.\(renew)", kind: .info)
        case .paymentFailed:
            if entitlement?.managedBy == .appStore {
                return Notice(
                    text: "The App Store couldn’t take your last payment, so your membership is on hold. Update your payment method there and it goes on.",
                    kind: .warn, help: .manage)
            }
            let again = purchases.isOpen ? " You can start it again here." : ""
            return Notice(text: "Your last payment didn’t go through, and your membership has ended.\(again)", kind: .warn)
        case .paused:
            return Notice(text: "Your membership is paused. Resume it and everything is back at once.", kind: .info, help: .openMembership)
        }
    }

    func load() async {
        if services.session.isMember, reason != .paused {
            notice = nil
            wasMember = true
            return isDone = true
        }
        guard page == .offers else { return }
        await purchases.load()
        if purchases.hasUnsentPurchase { notice = Notice(text: PurchaseCenter.Answer.notActivated.message ?? "", kind: .warn, help: .checkAgain) }
        if purchases.isWaitingForApproval { notice = Notice(text: PurchaseCenter.Answer.waitingForApproval.message ?? "", kind: .warn) }
    }

    func buy() async { show(await purchases.buy(plan, from: reason == .trialAvailable ? .paywall : .renew)) }
    func restore() async { show(await purchases.restore()) }
    func checkAgain() async { show(await purchases.checkAgain()) }

    /// An approval, or a membership from another device.
    func membershipChanged() { if services.session.isMember { isDone = true } }

    private func show(_ answer: PurchaseCenter.Answer) {
        switch answer {
        case .active:
            isDone = true
            notice = nil
            services.haptics.play(.achievement)
        case .besideOther:
            isDone = true
            notice = Notice(text: answer.message ?? "", kind: .warn, help: .manage)
        case .cancelled: break
        case .waitingForApproval: notice = Notice(text: answer.message ?? "", kind: .warn)
        case .notActivated: notice = Notice(text: answer.message ?? "", kind: .warn, help: .checkAgain)
        case .nothingToRestore: notice = Notice(text: answer.message ?? "", kind: .info)
        case .otherAccount, .notAllowed, .offline, .unavailable, .failed: notice = Notice(text: answer.message ?? "", kind: .bad)
        }
    }
}

extension Date {
    /// "12 Nov", or "12 Nov 2026".
    func membershipDay(_ zone: TimeZone, isLong: Bool = false) -> String {
        var style = Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: zone).day().month(.abbreviated)
        if isLong { style = style.year() }
        return formatted(style)
    }

    /// "November"
    func membershipMonth(_ zone: TimeZone) -> String {
        formatted(Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: zone).month(.wide))
    }
}
