import Foundation

/// An error code of the API (`packages/contracts/src/http/codes.ts`), or one made on the device. A code this build does
/// not know keeps its text.
public struct APIErrorCode: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    private init(_ raw: String) { rawValue = raw }

    public static let invalidJSON = Self("invalid_json")
    public static let validationFailed = Self("validation_failed")
    public static let unauthorized = Self("unauthorized")
    public static let subscriptionRequired = Self("subscription_required")
    public static let paymentUpdateRequired = Self("payment_update_required")
    public static let forbidden = Self("forbidden")
    public static let reverificationRequired = Self("reverification_required")
    public static let notFound = Self("not_found")
    public static let conflict = Self("conflict")
    public static let alreadySubscribed = Self("already_subscribed")
    public static let inFlight = Self("in_flight")
    public static let gone = Self("gone")
    public static let preconditionFailed = Self("precondition_failed")
    public static let payloadTooLarge = Self("payload_too_large")
    public static let idempotencyKeyReused = Self("idempotency_key_reused")
    public static let illegalPosition = Self("illegal_position")
    public static let illegalMoves = Self("illegal_moves")
    public static let clientUpgradeRequired = Self("client_upgrade_required")
    public static let rateLimited = Self("rate_limited")
    public static let fairUseLimit = Self("fair_use_limit")
    public static let `internal` = Self("internal")
    public static let upstreamUnavailable = Self("upstream_unavailable")
    public static let maintenance = Self("maintenance")
    public static let notConfigured = Self("not_configured")
    public static let unavailable = Self("unavailable")

    // Made on the device.

    /// No connection.
    public static let offline = Self("client_offline")
    /// The connection failed or broke.
    public static let network = Self("client_network")
    public static let timeout = Self("client_timeout")
    /// The task was cancelled. Never shown.
    public static let cancelled = Self("client_cancelled")
    /// The answer does not have the shape this build expects.
    public static let contractMismatch = Self("client_contract_mismatch")
}

/// Every failure of `APIClientProtocol`. Screens never show `message`: they map `code` and `reason` to their own copy.
public struct APIError: Error, Hashable, Sendable {
    public var code: APIErrorCode
    /// Nil when no answer arrived.
    public var status: Int?
    public var message: String
    /// `validation_failed`: the path of each wrong field and a sentence about it; `_` is the whole body.
    public var fields: [String: String]
    /// The envelope's `error.details`.
    public var details: JSONValue?
    public var retryAfter: Duration?
    public var requestID: String?

    public init(
        code: APIErrorCode, status: Int? = nil, message: String = "", fields: [String: String] = [:], details: JSONValue? = nil,
        retryAfter: Duration? = nil, requestID: String? = nil
    ) {
        self.code = code
        self.status = status
        self.message = message
        self.fields = fields
        self.details = details
        self.retryAfter = retryAfter
        self.requestID = requestID
    }

    /// `details.reason`
    public var reason: String? { details?["reason"]?.stringValue }

    /// The device could not reach the server.
    public var isConnectivity: Bool { [.offline, .network, .timeout].contains(code) }

    /// Repeating the same read later may work.
    public var isTransient: Bool { isConnectivity || (status.map { $0 >= 500 } ?? false) }

    /// The paywall reason of a 402, nil for every other error.
    public var paywallReason: PaywallReason? {
        switch code {
        case .subscriptionRequired: PaywallReason(serverReason: reason)
        case .paymentUpdateRequired: .paymentFailed
        default: nil
        }
    }
}
