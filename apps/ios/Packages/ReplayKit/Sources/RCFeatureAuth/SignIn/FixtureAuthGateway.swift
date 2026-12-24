#if DEBUG
import Foundation
import RCData

/// The sign-in service of fixture mode and of tests: no network, no account. It takes any address and password, and the
/// code 424242 as Clerk's test addresses do. What stands before the "@" chooses an answer: "nobody", "taken", "locked",
/// "google", "offline"; the password "wrong" is wrong.
@MainActor
final class FixtureAuthGateway: AuthGateway {
    static let code = "424242"

    var offered: [AuthProvider] = [.google, .apple]
    var stepUpMethods: [StepUpMethod] = [.emailCode(id: "idn_1", address: "k•••@example.com"), .password]
    /// What was asked for, in order, for tests.
    private(set) var calls: [String] = []
    /// Thrown by the next call, once.
    var nextFailure: AuthFailure?
    private let signedIn: @MainActor () -> Void
    private let pause: Duration

    /// `signedIn`: the session begins. `pause`: how long every answer takes, so that a waiting button can be seen.
    init(pause: Duration = .milliseconds(400), signedIn: @escaping @MainActor () -> Void = {}) {
        self.pause = pause
        self.signedIn = signedIn
    }

    private func answer(_ call: String, email: String = "") async throws(AuthFailure) {
        calls.append(call)
        try? await Task.sleep(for: pause)
        if let failure = nextFailure {
            nextFailure = nil
            throw failure
        }
        switch email.split(separator: "@").first {
        case "nobody": throw .unknownEmail
        case "taken": throw .emailTaken
        case "locked": throw .tooManyAttempts(seconds: 95)
        case "google": throw .noPassword
        case "offline": throw .unreachable
        default: break
        }
    }

    private func check(_ code: String) throws(AuthFailure) {
        switch code {
        case Self.code: break
        case "000000": throw .expiredCode
        default: throw .wrongCode
        }
    }

    func providers() async -> [AuthProvider] { offered }

    func signIn(email: String, password: String) async throws(AuthFailure) -> AuthStep {
        try await answer("signIn \(email)", email: email == "taken" ? "" : email)
        if password == "wrong" { throw .wrongPassword }
        return .deviceCode(sentTo: email)
    }
    func sendDeviceCode() async throws(AuthFailure) { try await answer("sendDeviceCode") }
    func confirmDevice(code: String) async throws(AuthFailure) {
        try await answer("confirmDevice \(code)")
        try check(code)
        signedIn()
    }

    func signUp(email: String, password: String) async throws(AuthFailure) -> AuthStep {
        try await answer("signUp \(email)", email: email)
        if password.count < AuthFailure.usualMinimum { throw .weakPassword(minimum: nil) }
        return .verifyEmail(sentTo: email)
    }
    func changeSignUp(email: String) async throws(AuthFailure) { try await answer("changeSignUp \(email)", email: email) }
    func sendSignUpCode() async throws(AuthFailure) { try await answer("sendSignUpCode") }
    func confirmSignUp(code: String) async throws(AuthFailure) {
        try await answer("confirmSignUp \(code)")
        try check(code)
        signedIn()
    }

    func signIn(with provider: AuthProvider) async throws(AuthFailure) -> AuthStep {
        try await answer("signIn with \(provider.rawValue)")
        signedIn()
        return .done
    }

    func startReset(email: String) async throws(AuthFailure) { try await answer("startReset \(email)", email: email) }
    func finishReset(code: String, password: String) async throws(AuthFailure) {
        try await answer("finishReset \(code)")
        try check(code)
        if password.count < AuthFailure.usualMinimum { throw .weakPassword(minimum: nil) }
    }
    func enter() {
        calls.append("enter")
        signedIn()
    }

    func startStepUp() async throws(AuthFailure) -> [StepUpMethod] {
        try await answer("startStepUp")
        return stepUpMethods
    }
    func sendStepUpCode(_ method: StepUpMethod) async throws(AuthFailure) { try await answer("sendStepUpCode") }
    func confirmStepUp(_ method: StepUpMethod, answer text: String) async throws(AuthFailure) -> [StepUpMethod] {
        try await answer("confirmStepUp")
        if method == .password {
            if text == "wrong" { throw .wrongPassword }
        } else {
            try check(text)
        }
        return []
    }
}
#endif
