import RCData

/// The sign-in service as the sign-in screens need it: Clerk in the app, a double in fixture mode and in tests.
///
/// One attempt at a time: a code always belongs to the last `signIn`, `signUp` or `startReset`.
@MainActor
protocol AuthGateway: AnyObject {
    /// The other companies one can sign in with on this instance. Asked once per screen; the answer is quick after launch.
    func providers() async -> [AuthProvider]

    func signIn(email: String, password: String) async throws(AuthFailure) -> AuthStep
    /// A new phone proves itself with a code (Clerk's "client trust").
    func sendDeviceCode() async throws(AuthFailure)
    func confirmDevice(code: String) async throws(AuthFailure)

    func signUp(email: String, password: String) async throws(AuthFailure) -> AuthStep
    /// The same sign-up under another address; sends the code.
    func changeSignUp(email: String) async throws(AuthFailure)
    func sendSignUpCode() async throws(AuthFailure)
    func confirmSignUp(code: String) async throws(AuthFailure)

    /// Signs in or up in the system's sheet. An unknown person becomes a new account.
    func signIn(with provider: AuthProvider) async throws(AuthFailure) -> AuthStep

    /// Sends the code for a new password.
    func startReset(email: String) async throws(AuthFailure)
    /// Signs in at the end; the rest of the app hears of it with `enter()`.
    func finishReset(code: String, password: String) async throws(AuthFailure)
    /// The person has read "You’re all set."
    func enter()

    /// The ways to prove who one is, best first. Empty: the account has none.
    func startStepUp() async throws(AuthFailure) -> [StepUpMethod]
    func sendStepUpCode(_ method: StepUpMethod) async throws(AuthFailure)
    /// Empty: confirmed, and a new token is there. Otherwise the second stage's ways.
    func confirmStepUp(_ method: StepUpMethod, answer: String) async throws(AuthFailure) -> [StepUpMethod]
}

enum AuthProvider: String, CaseIterable, Hashable, Sendable {
    case google, apple

    var name: String {
        switch self {
        case .google: "Google"
        case .apple: "Apple"
        }
    }
}

enum AuthStep: Hashable, Sendable {
    /// Signed in. The app changes its root by itself.
    case done
    /// A code went to this address, to prove a new device.
    case deviceCode(sentTo: String)
    /// A code went to this address, to prove that it is the person's.
    case verifyEmail(sentTo: String)
}

enum StepUpMethod: Hashable, Sendable {
    case emailCode(id: String, address: String)
    case phoneCode(id: String, number: String)
    case password
    case authenticator
    case backupCode

    /// Something is sent before the person can answer.
    var sendsCode: Bool {
        switch self {
        case .emailCode, .phoneCode: true
        case .password, .authenticator, .backupCode: false
        }
    }
}

/// Why signing in did not work, in the words of docs/native/analysis/02 §3.7.
enum AuthFailure: Error, Hashable, Sendable {
    /// The person closed the system's sheet.
    case cancelled
    case wrongPassword
    case unknownEmail
    /// The account has no password: it signs in with Google or Apple.
    case noPassword
    case emailTaken
    /// Too short, too common, or known from a leak. `minimum`: the length this instance wants, when it says so.
    case weakPassword(minimum: Int?)
    case invalidEmail
    case emailMissing
    case passwordMissing
    case wrongCode
    case expiredCode
    /// Too many wrong codes: only a new one helps.
    case codeUsedUp
    case tooManyAttempts(seconds: Int)
    case unreachable
    case other

    var message: String {
        switch self {
        case .cancelled: "Sign-in was cancelled."
        case .wrongPassword: "That password isn’t right. Try again or reset it."
        case .unknownEmail: "No account uses this email."
        case .noPassword: "This account uses Google or Apple. Continue with one of them."
        case .emailTaken: "An account already uses this email."
        case .weakPassword(let minimum): "Use \(minimum ?? Self.usualMinimum) or more characters. Common passwords aren’t allowed."
        case .invalidEmail: "Enter a valid email address."
        case .emailMissing: "Enter your email address."
        case .passwordMissing: "Enter your password."
        case .wrongCode: "That code doesn’t match. Check the latest email and try again."
        case .expiredCode: "This code has expired. Send a new one below."
        case .codeUsedUp: "Too many attempts. Send a new code and try again."
        case .tooManyAttempts: "Too many attempts. Wait a moment and try again."
        case .unreachable: "Couldn’t reach the sign-in service. Check your connection and try again."
        case .other: "Something went wrong. Try again."
        }
    }

    static let usualMinimum = 8
}
