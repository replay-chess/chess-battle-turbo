import Foundation

// How an answer that is not a success becomes an `APIError`: docs/native/analysis/01 §3, `apps/web/lib/api/errors.ts`.

extension APIError {
    /// The envelope, the older `{"error": "text"}`, or a page that is no JSON at all.
    init(response: HTTPURLResponse, body: Data, now: Date = Date()) {
        let status = response.statusCode
        let json = try? JSONDecoder().decode(JSONValue.self, from: body)
        let requestID = response.value(forHTTPHeaderField: "x-request-id")
        let headerRetry = response.value(forHTTPHeaderField: "Retry-After").flatMap { Self.seconds(retryAfter: $0, now: now) }

        if let error = json?["error"], error.objectValue != nil {
            self.init(
                code: APIErrorCode(rawValue: error["code"]?.stringValue ?? "internal"), status: status,
                message: error["message"]?.stringValue ?? "",
                fields: (error["fields"]?.objectValue ?? [:]).compactMapValues(\.stringValue),
                details: error["details"]?.objectValue == nil ? nil : error["details"],
                retryAfter: (error["retryAfterSec"]?.doubleValue ?? headerRetry).map { .seconds($0) },
                requestID: error["requestId"]?.stringValue ?? requestID)
            return
        }

        var details = json?["details"]?.objectValue ?? [:]
        for key in ["reason", "upgradeUrl"] where details[key] == nil { details[key] = json?[key] }
        self.init(
            code: json?["code"]?.stringValue.map(APIErrorCode.init(rawValue:)) ?? Self.code(for: status), status: status,
            message: json?["error"]?.stringValue ?? json?["message"]?.stringValue ?? "",
            details: details.isEmpty ? nil : .object(details),
            retryAfter: (json?["retryAfterSec"]?.doubleValue ?? headerRetry).map { .seconds($0) }, requestID: requestID)
    }

    private static func code(for status: Int) -> APIErrorCode {
        switch status {
        case 400: .validationFailed
        case 401: .unauthorized
        case 402: .subscriptionRequired
        case 403: .forbidden
        case 404: .notFound
        case 409: .conflict
        case 410: .gone
        case 412: .preconditionFailed
        case 413: .payloadTooLarge
        case 426: .clientUpgradeRequired
        case 429: .rateLimited
        case 502: .upstreamUnavailable
        case 503, 504: .unavailable
        default: .internal
        }
    }

    /// Seconds, or a date.
    private static func seconds(retryAfter value: String, now: Date) -> Double? {
        if let seconds = Double(value) { return max(0, seconds) }
        return Date(httpHeader: value).map { max(0, $0.timeIntervalSince(now).rounded(.up)) }
    }

    /// Everything else that can go wrong between a request and its value.
    init(_ error: any Error) {
        switch error {
        case let error as APIError: self = error
        case is CancellationError: self.init(code: .cancelled)
        case let error as URLError: self.init(code: Self.code(for: error.code))
        case is DecodingError: self.init(code: .contractMismatch)
        default: self.init(code: .network)
        }
    }

    private static func code(for error: URLError.Code) -> APIErrorCode {
        switch error {
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: .offline
        case .timedOut: .timeout
        case .cancelled: .cancelled
        default: .network
        }
    }
}
