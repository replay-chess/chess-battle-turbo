import Foundation
import RCData

/// How a person signs in, and the changes to it. Clerk keeps all of this; the fixtures have a stand-in.
@MainActor
protocol AccountSecurity: AnyObject {
    var methods: SignInMethods { get }

    /// Starts to confirm that it is really the person (`11` §8.1).
    func beginStepUp() async throws(SecurityFailure) -> StepUpStage
    func sendCode(for factor: StepUpFactor, second: Bool) async throws(SecurityFailure)
    func confirm(_ factor: StepUpFactor, second: Bool, with secret: String) async throws(SecurityFailure) -> StepUpStage
    /// The server reads the confirmation from the session's token, so the old one must go.
    func renewToken() async

    /// Adds the address and sends it a code.
    func startEmailChange(to email: String) async throws(SecurityFailure)
    func resendEmailCode() async throws(SecurityFailure)
    func confirmEmailChange(code: String) async throws(SecurityFailure)
    func savePassword(current: String?, new: String) async throws(SecurityFailure)
}

struct SignInMethods: Equatable {
    struct Provider: Equatable, Identifiable {
        /// "Google", "Apple"
        var name: String
        var email: String
        var id: String { name }
    }

    var email: String?
    var hasPassword = false
    var providers: [Provider] = []

    var usesApple: Bool { providers.contains { $0.name == "Apple" } }
}

enum StepUpFactor: Hashable {
    case emailCode(id: String, hint: String?)
    case phoneCode(id: String, hint: String?)
    case password, authenticator, backupCode

    var sendsCode: Bool {
        switch self {
        case .emailCode, .phoneCode: true
        case .password, .authenticator, .backupCode: false
        }
    }
}

enum StepUpStage: Equatable {
    case done
    case first([StepUpFactor])
    case second([StepUpFactor])
}

/// What went wrong, without Clerk's own words.
enum SecurityFailure: Error, Equatable {
    /// The person has to confirm that it is really them first.
    case needsStepUp
    /// The person closed the confirmation.
    case cancelled
    case wrongCode, expiredCode
    case wrongPassword, weakPassword
    /// The least number of characters, when Clerk said it.
    case shortPassword(Int?)
    case emailTaken, emailInvalid
    case tooManyTries
    case offline
    case other

    /// From Clerk's error code. `words`: "Passwords must be 15 characters or more."
    init(code: String, words: String? = nil) {
        self = switch code {
        case "session_reverification_required": .needsStepUp
        case "form_code_incorrect", "verification_failed", "form_param_max_length_exceeded": .wrongCode
        case "verification_expired": .expiredCode
        case "form_password_incorrect": .wrongPassword
        case "form_password_length_too_short": .shortPassword(words?.firstMatch(of: /\d+/).flatMap { Int($0.output) })
        case "form_password_pwned", "form_password_validation_failed", "form_password_not_strong_enough": .weakPassword
        case "form_identifier_exists", "email_address_exists": .emailTaken
        case "form_param_format_invalid", "form_param_nil": .emailInvalid
        case "too_many_requests", "rate_limit_exceeded", "user_locked": .tooManyTries
        default: .other
        }
    }
}

enum AccountText {
    static let host = "playchess.tech"

    static func looksLikeEmail(_ text: String) -> Bool {
        text.count <= 254 && text.wholeMatch(of: /[^\s@]+@[^\s@]+\.[^\s@]{2,}/) != nil
    }

    static func day(_ date: Date?) -> String {
        date?.formatted(.dateTime.day().month(.abbreviated).locale(Locale(identifier: "en_GB"))) ?? "soon"
    }

    static func password(_ methods: SignInMethods) -> String {
        if methods.hasPassword { return "Signs you in with your email address" }
        if let provider = methods.providers.first { return "Not set. You sign in with \(provider.name)." }
        return "Not set. You sign in with a code we email you."
    }

    static func username(_ name: String?) -> String {
        name.map { "\(host)/@\($0) · you can change it once every 30 days" } ?? "Pick a handle for \(host)/@you"
    }

    /// "0:45"
    static func resend(in seconds: Int) -> String { "Resend in \(seconds / 60):\(String(format: "%02d", seconds % 60))" }
}
