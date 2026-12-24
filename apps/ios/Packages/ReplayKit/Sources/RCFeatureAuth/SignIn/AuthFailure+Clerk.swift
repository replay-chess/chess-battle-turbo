import AuthenticationServices
import ClerkKit
import Foundation

extension AuthFailure {
    /// What an error of Clerk's SDK means for the person.
    init(_ error: any Error) {
        switch error {
        case let failure as AuthFailure: self = failure
        case let error as ClerkAPIError:
            self.init(
                code: error.code, field: error.context?["paramName"], wait: Self.seconds(in: error.meta),
                text: error.longMessage ?? error.message)
        case is CancellationError: self = .cancelled
        case let error as ASWebAuthenticationSessionError where error.code == .canceledLogin: self = .cancelled
        case let error as ASAuthorizationError where error.code == .canceled: self = .cancelled
        // No Apple account on the device: the system has said so itself.
        case let error as ASAuthorizationError where error.code == .unknown: self = .cancelled
        case let error as URLError where error.code == .cancelled: self = .cancelled
        case is URLError: self = .unreachable
        default: self = .other
        }
    }

    /// `field`: the input the error is about, in Clerk's words. `wait`: seconds until the next try counts.
    init(code: String, field: String? = nil, wait: Int? = nil, text: String? = nil) {
        self =
            switch code {
            case "user_locked", "too_many_requests", "rate_limit_exceeded": .tooManyAttempts(seconds: wait ?? Self.usualWait)
            case "form_password_incorrect": .wrongPassword
            case "form_identifier_not_found", "invitation_account_not_exists": .unknownEmail
            case "strategy_for_user_invalid", "form_password_not_set": .noPassword
            case "form_identifier_exists": .emailTaken
            case "form_password_length_too_short": .weakPassword(minimum: text.flatMap(Self.number))
            case "form_password_pwned", "form_password_validation_failed", "form_password_size_in_bytes_exceeded",
                "form_password_not_strong_enough", "form_password_length_too_long":
                .weakPassword(minimum: nil)
            case "form_param_nil", "form_param_missing": field == "password" ? .passwordMissing : .emailMissing
            case "form_param_format_invalid", "form_email_address_blocked", "form_param_value_invalid":
                field == "code" ? .wrongCode : field == "password" ? .weakPassword(minimum: nil) : .invalidEmail
            case "form_code_incorrect": .wrongCode
            case "verification_expired": .expiredCode
            case "verification_failed": .codeUsedUp
            case "network_error", "request_timeout": .unreachable
            default: .other
            }
    }

    /// Clerk names no time with a plain 429.
    static let usualWait = 30

    private static func seconds(in meta: JSON?) -> Int? {
        guard case .number(let seconds)? = meta?["lockout_expires_in_seconds"] ?? meta?["lockoutExpiresInSeconds"] else { return nil }
        return Int(seconds.rounded(.up))
    }

    /// "Passwords must be 15 characters or more."
    private static func number(in text: String) -> Int? {
        text.split { !$0.isNumber }.first.flatMap { Int($0) }
    }
}
