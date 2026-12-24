import Foundation

// Membership and billing: `packages/contracts/src/http/billing.ts`, `iap.ts`. The entitlement itself is in `Me`.

/// Who bills the membership. Only there it can be changed (ARCHITECTURE R11).
public enum MembershipManager: String, UnknownDecodable {
    case web, unknown
    case appStore = "app_store"
    case googlePlay = "google_play"
}

/// `GET /api/billing/membership`
public struct MembershipView: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case active, trial, cancelling, switching, lifetime, expired, free, paused, unknown
        case activeYearly = "active_yearly"
        case trialCancelled = "trial_cancelled"
        case pastDue = "past_due"
    }

    public struct Plan: Codable, Hashable, Sendable {
        public var key: PlanKey?
        /// "Coaching"
        public var name: String?
        public var priceCents: Int?
        public var currency: String
        public var interval: PlanInterval?
    }

    public struct Trial: Codable, Hashable, Sendable {
        public var active: Bool
        public var used: Bool
        public var startedAt: Date?
        public var endsAt: Date?
        public var day: Int?
        public var daysLeft: Int
    }

    public struct ScheduledChange: Codable, Hashable, Sendable {
        public var planKey: PlanKey
        public var effectiveAt: Date
    }

    public struct Pause: Codable, Hashable, Sendable {
        public enum Phase: String, UnknownDecodable { case scheduled, active, unknown }
        public var phase: Phase
        public var from: Date
        public var until: Date
    }

    public struct Payment: Codable, Hashable, Sendable {
        public var lastFailedAt: Date?
        public var reason: String?
        public var nextRetryAt: Date?
    }

    /// Which buttons the server allows now.
    public struct Actions: Codable, Hashable, Sendable {
        public var switchTo: [PlanKey]
        public var cancel: Bool
        public var resume: Bool
        public var keepYearly: Bool
        public var pause: Bool
        public var cancelPause: Bool
        public var resumeNow: Bool
        public var updatePayment: Bool
        public var portal: Bool
        public var renew: Bool
        public var startTrial: Bool
    }

    public enum Note: String, UnknownDecodable {
        case unknown
        case adminNoMembership = "admin_no_membership"
        case paywallOff = "paywall_off"
    }

    public struct Freshness: Codable, Hashable, Sendable {
        public var source: String
        public var subscriptionUpdatedAt: Date?
    }

    public var state: State
    public var plan: Plan
    public var periodEnd: Date?
    public var cancelAtPeriodEnd: Bool
    public var cancelledAt: Date?
    public var trial: Trial
    public var scheduledChange: ScheduledChange?
    public var pause: Pause?
    public var payment: Payment
    public var actions: Actions
    public var managedBy: MembershipManager?
    public var notes: [Note]
    public var summary: String
    public var freshness: Freshness
}

/// `GET /api/billing/details`: the card and the invoices of a web membership.
public struct BillingDetails: Codable, Hashable, Sendable {
    public struct Card: Codable, Hashable, Sendable {
        public var network: String
        public var last4: String
        public var expMonth: String
        public var expYear: String
        public var declined: Bool
    }

    public struct Invoice: Codable, Hashable, Sendable, Identifiable {
        public enum Status: String, UnknownDecodable {
            case paid, failed, refunded, unknown
            case noCharge = "no_charge"
        }
        public var paymentId: String
        public var date: Date
        public var description: String
        public var amountCents: Int
        public var currency: String
        public var status: Status
        public var invoiceUrl: String?
        public var id: String { paymentId }
    }

    public var card: Card?
    @Lossy public var invoices: [Invoice]
    /// The payment provider did not answer; the list may be old or empty.
    public var degraded: Bool
}

public enum PlanChangeKind: String, UnknownDecodable { case upgrade, downgrade, unknown }

/// What a plan change would cost.
public struct PlanChangePreview: Codable, Hashable, Sendable {
    public struct Preview: Codable, Hashable, Sendable {
        public struct LineItem: Codable, Hashable, Sendable {
            public var type: String
            public var name: String?
            public var description: String?
            public var quantity: Double?
            public var unitPriceCents: Int?
            public var prorationFactor: Double?
            public var taxCents: Int?
        }

        public struct Plan: Codable, Hashable, Sendable {
            public var productId: String?
            public var planKey: PlanKey?
            public var interval: PlanInterval?
            public var priceCents: Int?
            public var nextBillingDate: String?
            public var status: String?
        }

        public var immediateChargeCents: Int?
        public var currency: String?
        public var taxCents: Int?
        public var customerCreditsCents: Int?
        public var effectiveAt: String?
        public var lineItems: [LineItem]
        public var newPlan: Plan
    }

    public struct Estimate: Codable, Hashable, Sendable {
        public var amountCents: Int
        public var currency: String
        public var effectiveAt: Date
    }

    public var preview: Preview?
    public var change: PlanChangeKind
    /// When the payment provider gave no preview.
    public var estimate: Estimate?
}

public struct PlanChanged: Codable, Hashable, Sendable {
    public var membership: MembershipView
    public var message: String
    public var change: PlanChangeKind
    /// The bank asks for a confirmation on this page.
    public var paymentLink: String?
}

public struct MembershipOnly: Codable, Hashable, Sendable { public var membership: MembershipView }

public struct MembershipChanged: Codable, Hashable, Sendable {
    public var membership: MembershipView
    public var message: String
}

public struct PaymentMethodLink: Codable, Hashable, Sendable {
    public var paymentLink: String
    public var expiresOn: Date?
}

public struct BillingPortal: Codable, Hashable, Sendable { public var url: String }

/// The answer of `POST /api/billing/refresh`.
public struct BillingRefreshed: Codable, Hashable, Sendable {
    public var entitlement: Entitlement
    public var refreshed: Bool
    public var membership: MembershipView?
}

/// `GET /api/billing/activation`: is the purchase through?
public struct Activation: Codable, Hashable, Sendable {
    public enum State: String, UnknownDecodable {
        case pending, active, failed, unknown
        case notFound = "not_found"
    }

    public enum Reason: String, UnknownDecodable {
        case declined, cancelled, unpaid, processing, unknown
        case alreadyMember = "already_member"
    }

    public struct Trial: Codable, Hashable, Sendable {
        public var active: Bool
        public var endsAt: Date?
        public var chargeDate: Date?
    }

    public struct Plan: Codable, Hashable, Sendable {
        public var interval: PlanInterval?
        public var priceCents: Int
        public var lifetime: Bool
    }

    public var state: State
    public var reason: Reason?
    public var resumeUrl: String?
    public var entitlement: Entitlement
    public var trial: Trial
    public var plan: Plan?
    public var emailMasked: String?
    public var reference: String?
    public var waitedMs: Int
}

/// The answer after a store purchase was shown to the server.
public struct StorePurchase: Codable, Hashable, Sendable {
    public struct Purchase: Codable, Hashable, Sendable {
        public enum Result: String, UnknownDecodable {
            case applied, pending, unknown
            /// The person also has a membership from the website.
            case besideWeb = "beside_web"
            /// … or from the other store.
            case besideStore = "beside_store"
            case notActive = "not_active"
        }
        public var store: MembershipManager
        public var plan: PlanKey
        public var status: SubscriptionStatus
        public var result: Result
    }

    public var entitlement: Entitlement
    public var membership: MembershipView
    public var purchase: Purchase
}

/// The body of `POST /api/subscription/cancel`.
public struct Cancellation: Codable, Hashable, Sendable {
    public enum Feedback: String, Codable, Hashable, Sendable, CaseIterable {
        case unused, other
        case tooExpensive = "too_expensive"
        case missingFeatures = "missing_features"
        case switchedService = "switched_service"
        case customerService = "customer_service"
        case lowQuality = "low_quality"
        case tooComplex = "too_complex"
    }

    public enum Offer: String, Codable, Hashable, Sendable { case pause, yearly, both, none }

    public var feedback: Feedback
    public var comment: String?
    public var offerShown: Offer

    public init(feedback: Feedback, comment: String? = nil, offerShown: Offer = .none) {
        self.feedback = feedback
        self.comment = comment
        self.offerShown = offerShown
    }
}

/// What `resumeMembership` takes back.
public enum ResumeTarget: String, Codable, Hashable, Sendable { case cancellation, pause }

// MARK: - Endpoints

private let billingCaches = ["/api/billing/", "/api/me"]

extension APIRequest where Value == MembershipView {
    public static func membership() -> Self { Self(.get, "/api/billing/membership", cache: .maxAge(.seconds(300)), keepsCopy: true) }
}

extension APIRequest where Value == BillingDetails {
    public static func billingDetails() -> Self { Self(.get, "/api/billing/details", cache: .none, timeout: .seconds(10)) }
}

extension APIRequest where Value == BillingRefreshed {
    /// Asks the payment provider again.
    public static func refreshBilling() -> Self { Self(.post, "/api/billing/refresh", cache: .none, invalidates: billingCaches) }
}

extension APIRequest where Value == Activation {
    /// `force` looks at the payment provider once more.
    public static func activation(checkout id: String? = nil, force: Bool = false) -> Self {
        Self(.get, "/api/billing/activation", query: Query().with("checkout_id", id).with("force", force ? "1" : nil), cache: .none)
    }
}

extension APIRequest where Value == StorePurchase {
    /// `signedTransaction` is StoreKit's JWS (`VerificationResult.jwsRepresentation`). Safe to repeat: finish the
    /// transaction only after this answered.
    public static func applePurchase(signedTransaction: String) -> Self {
        Self(
            .post, "/api/billing/iap/apple", body: ["signedTransaction": signedTransaction], cache: .none, timeout: .seconds(30),
            invalidates: billingCaches)
    }
}

extension APIRequest where Value == BillingPortal {
    public static func billingPortal(returnPath: String? = nil) -> Self {
        Self(.post, "/api/billing/portal", body: BillingPortalBody(returnPath: returnPath), cache: .none)
    }
}

extension APIRequest where Value == PlanChangePreview {
    /// `plan` is monthly or yearly.
    public static func previewPlanChange(to plan: PlanKey) -> Self {
        Self(.post, "/api/subscription/change-plan/preview", body: ["plan": plan], cache: .none, timeout: .seconds(4))
    }
}

extension APIRequest where Value == PlanChanged {
    public static func changePlan(to plan: PlanKey, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/subscription/change-plan", body: ["plan": plan], idempotencyKey: key, cache: .none, invalidates: billingCaches)
    }
}

extension APIRequest where Value == MembershipOnly {
    /// Takes a planned change back.
    public static func cancelPlanChange() -> Self {
        Self(.delete, "/api/subscription/change-plan", cache: .none, invalidates: billingCaches)
    }
}

extension APIRequest where Value == MembershipChanged {
    public static func cancelMembership(_ cancellation: Cancellation) -> Self {
        Self(.post, "/api/subscription/cancel", body: cancellation, cache: .none, invalidates: billingCaches)
    }

    /// Takes a cancellation or a pause back.
    public static func resumeMembership(_ what: ResumeTarget? = nil) -> Self {
        Self(.post, "/api/subscription/resume", body: ResumeMembershipBody(what: what), cache: .none, invalidates: billingCaches)
    }

    /// One month.
    public static func pauseMembership(key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/subscription/pause", body: ["months": 1], idempotencyKey: key, cache: .none, invalidates: billingCaches)
    }
}

extension APIRequest where Value == PaymentMethodLink {
    public static func updatePaymentMethod(key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/subscription/payment-method", body: EmptyBody(), idempotencyKey: key, cache: .none)
    }
}

extension APIRequest where Value == Data {
    /// An invoice as PDF. The server redirects to the payment provider; the token is not sent there.
    public static func invoice(_ paymentId: String) -> Self {
        Self(.get, "/api/billing/invoices/\(paymentId.pathSegment)", cache: .none, timeout: .seconds(30))
    }
}

// MARK: - Bodies

private struct BillingPortalBody: Encodable { var returnPath: String? }

private struct ResumeMembershipBody: Encodable { var what: ResumeTarget? }
