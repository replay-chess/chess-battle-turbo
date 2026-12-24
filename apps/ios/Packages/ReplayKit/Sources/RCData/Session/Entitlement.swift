import Foundation

public enum MembershipState: String, UnknownDecodable {
    case member, trial, grace, cancelling, lapsed, none, paused, unknown
}

public enum SubscriptionStatus: String, UnknownDecodable {
    case pending, active, paused, cancelled, failed, expired, unknown
    case onHold = "on_hold"
    case pastDue = "past_due"
}

public enum PlanKey: String, UnknownDecodable {
    case monthly, yearly, lifetime, unknown
}

public enum PlanInterval: String, UnknownDecodable {
    case month, year, unknown
}

public struct PaymentIssue: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case banner, expired, unknown
        case lastDay = "last_day"
    }

    public var state: State
    public var accessEndsAt: Date
    /// "Nov 12", formatted by the server in UTC.
    public var accessEndsAtLabel: String

    public init(state: State, accessEndsAt: Date, accessEndsAtLabel: String) {
        self.state = state
        self.accessEndsAt = accessEndsAt
        self.accessEndsAtLabel = accessEndsAtLabel
    }
}

public struct TrialState: Codable, Hashable, Sendable {
    public var active: Bool
    public var used: Bool
    public var endsAt: Date?
    public var daysLeft: Int?
    public var eligible: Bool

    public init(active: Bool, used: Bool, endsAt: Date? = nil, daysLeft: Int? = nil, eligible: Bool) {
        self.active = active
        self.used = used
        self.endsAt = endsAt
        self.daysLeft = daysLeft
        self.eligible = eligible
    }
}

/// What the person may use. `packages/contracts/src/http/me.ts`.
public struct Entitlement: Codable, Hashable, Sendable {
    public var state: MembershipState
    /// What the server's member routes decide: entitled, or an admin, or the paywall is off. Gate screens on this.
    public var member: Bool
    /// Billing truth only.
    public var entitled: Bool
    public var paywall: Bool
    public var planKey: PlanKey?
    public var interval: PlanInterval?
    public var priceCents: Int?
    public var status: SubscriptionStatus?
    public var currentPeriodEnd: Date?
    public var cancelAtPeriodEnd: Bool
    public var trial: TrialState
    public var paymentIssue: PaymentIssue?
    public var hasBillingPortal: Bool
    /// Set when a store bills the membership, nil for the website.
    public var managedBy: MembershipManager?

    public init(
        state: MembershipState, member: Bool, entitled: Bool, paywall: Bool = true, planKey: PlanKey? = nil,
        interval: PlanInterval? = nil, priceCents: Int? = nil, status: SubscriptionStatus? = nil,
        currentPeriodEnd: Date? = nil, cancelAtPeriodEnd: Bool = false, trial: TrialState,
        paymentIssue: PaymentIssue? = nil, hasBillingPortal: Bool = false,
        managedBy: MembershipManager? = nil
    ) {
        self.state = state
        self.member = member
        self.entitled = entitled
        self.paywall = paywall
        self.planKey = planKey
        self.interval = interval
        self.priceCents = priceCents
        self.status = status
        self.currentPeriodEnd = currentPeriodEnd
        self.cancelAtPeriodEnd = cancelAtPeriodEnd
        self.trial = trial
        self.paymentIssue = paymentIssue
        self.hasBillingPortal = hasBillingPortal
        self.managedBy = managedBy
    }

    /// Why this person would meet the paywall, for a gate before any request is made. A port of `reasonFor()`
    /// (`apps/web/lib/auth/membership.ts`); the reason in a 402 wins, because only the server knows whether a lapsed
    /// person ever paid.
    public var paywallReason: PaywallReason {
        switch state {
        case .paused: return .paused
        case .none: return trial.eligible ? .trialAvailable : .trialUsed
        default: break
        }
        if paymentIssue?.state == .expired { return .paymentFailed }
        if state == .lapsed, trial.used, planKey == nil { return .trialUsed }
        return .expired
    }
}
