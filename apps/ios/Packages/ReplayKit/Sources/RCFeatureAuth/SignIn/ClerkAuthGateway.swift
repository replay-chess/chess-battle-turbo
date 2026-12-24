import ClerkKit
import Foundation
import RCData
import os

/// The sign-in screens' way to Clerk (docs/native/analysis/02 §2.6, §3).
@MainActor
final class ClerkAuthGateway: AuthGateway {
    private var attempt: SignIn?
    private var newAccount: SignUp?
    private var verification: Session?
    private let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "app", category: "sign-in")

    // MARK: Ways in

    func providers() async -> [AuthProvider] {
        if Clerk.shared.environment == nil { _ = try? await Clerk.shared.refreshEnvironment() }
        guard let social = Clerk.shared.environment?.userSettings.social else { return [] }
        return [.google, .apple].filter { provider in
            social.values.contains { $0.strategy == "oauth_\(provider.rawValue)" && $0.enabled && $0.authenticatable && !$0.notSelectable }
        }
    }

    // MARK: Sign in

    func signIn(email: String, password: String) async throws(AuthFailure) -> AuthStep {
        try await run { [self] in
            do {
                let signIn = try await Clerk.shared.auth.signInWithPassword(identifier: email, password: password)
                return try await step(after: signIn, email: email)
            } catch let error as ClerkAPIError where Self.isSignedIn(error) { return .done }
        }
    }

    private func step(after signIn: SignIn, email: String) async throws -> AuthStep {
        attempt = signIn
        switch signIn.status {
        case .complete: return .done
        case .needsClientTrust, .needsSecondFactor:
            attempt = try await signIn.sendMfaEmailCode()
            return .deviceCode(sentTo: signIn.identifier ?? email)
        default:
            logger.error("Sign-in stopped at \(String(describing: signIn.status), privacy: .public)")
            throw AuthFailure.other
        }
    }

    func sendDeviceCode() async throws(AuthFailure) {
        try await run { [self] in attempt = try await current(attempt).sendMfaEmailCode() }
    }

    func confirmDevice(code: String) async throws(AuthFailure) {
        try await run { [self] in
            let result = try await current(attempt).verifyMfaCode(code, type: .emailCode)
            attempt = result
            guard result.status == .complete else { throw AuthFailure.wrongCode }
        }
    }

    // MARK: Sign up

    /// The server's list of sources has no name for the apps yet, and it drops a name that it does not know (02 §3.3).
    private static let metadata: JSON = ["signupSource": "other", "planIntent": nil, "v": 1]

    func signUp(email: String, password: String) async throws(AuthFailure) -> AuthStep {
        try await run { [self] in
            let signUp = try await Clerk.shared.auth.signUp(emailAddress: email, password: password, unsafeMetadata: Self.metadata)
            newAccount = signUp
            if signUp.status == .complete { return .done }
            newAccount = try await signUp.sendEmailCode()
            return .verifyEmail(sentTo: email)
        }
    }

    func changeSignUp(email: String) async throws(AuthFailure) {
        try await run { [self] in
            let signUp = try await current(newAccount).update(emailAddress: email)
            newAccount = try await signUp.sendEmailCode()
        }
    }

    func sendSignUpCode() async throws(AuthFailure) {
        try await run { [self] in newAccount = try await current(newAccount).sendEmailCode() }
    }

    func confirmSignUp(code: String) async throws(AuthFailure) {
        try await run { [self] in
            let result = try await current(newAccount).verifyEmailCode(code)
            newAccount = result
            guard result.status == .complete else { throw AuthFailure.other }
        }
    }

    // MARK: Google and Apple

    func signIn(with provider: AuthProvider) async throws(AuthFailure) -> AuthStep {
        try await run { [self] in
            let result: TransferFlowResult
            do {
                switch provider {
                case .google: result = try await Clerk.shared.auth.signInWithOAuth(provider: .google, unsafeMetadata: Self.metadata)
                case .apple: result = try await Clerk.shared.auth.signInWithApple(unsafeMetadata: Self.metadata)
                }
            } catch let error as ClerkAPIError where Self.isSignedIn(error) { return .done }
            switch result {
            case .signIn(let signIn): return try await step(after: signIn, email: signIn.identifier ?? "")
            case .signUp(let signUp):
                newAccount = signUp
                guard signUp.status == .complete else {
                    logger.error("Sign-up with \(provider.rawValue, privacy: .public) lacks \(signUp.missingFields.count) fields")
                    throw AuthFailure.other
                }
                return .done
            }
        }
    }

    // MARK: Password

    func startReset(email: String) async throws(AuthFailure) {
        try await run { [self] in
            let signIn = try await Clerk.shared.auth.signIn(email)
            attempt = signIn
            guard signIn.supportedFirstFactors?.contains(where: { $0.strategy.rawValue == "reset_password_email_code" }) != false else {
                throw AuthFailure.noPassword
            }
            attempt = try await signIn.sendResetPasswordEmailCode()
        }
    }

    func finishReset(code: String, password: String) async throws(AuthFailure) {
        // The new session waits until the person has read that the password is changed.
        ClerkAuthProvider.holdsNewSession = true
        do {
            try await run { [self] in
                var signIn = try current(attempt)
                // The code counts once: after a refused password only the password is sent again.
                if signIn.status != .needsNewPassword { signIn = try await signIn.verifyCode(code) }
                attempt = signIn
                guard signIn.status == .needsNewPassword else { throw AuthFailure.wrongCode }
                signIn = try await signIn.resetPassword(newPassword: password, signOutOfOtherSessions: true)
                attempt = signIn
                guard signIn.status == .complete else { throw AuthFailure.other }
            }
        } catch {
            ClerkAuthProvider.holdsNewSession = false
            throw error
        }
    }

    func enter() { ClerkAuthProvider.holdsNewSession = false }

    // MARK: Step-up

    func startStepUp() async throws(AuthFailure) -> [StepUpMethod] {
        try await run { [self] in
            guard let session = Clerk.shared.session else { throw AuthFailure.other }
            verification = session
            return methods(try await session.startVerification(level: .secondFactor))
        }
    }

    func sendStepUpCode(_ method: StepUpMethod) async throws(AuthFailure) {
        try await run { [self] in
            let session = try current(verification)
            switch method {
            case .emailCode(let id, _): _ = try await session.sendEmailCode(emailAddressId: id)
            case .phoneCode(let id, _): _ = try await session.sendPhoneCode(phoneNumberId: id)
            case .password, .authenticator, .backupCode: break
            }
        }
    }

    func confirmStepUp(_ method: StepUpMethod, answer: String) async throws(AuthFailure) -> [StepUpMethod] {
        try await run { [self] in
            let session = try current(verification)
            let result: SessionVerification =
                switch method {
                case .emailCode: try await session.verifyWithEmailCode(code: answer)
                case .phoneCode: try await session.verifyWithPhoneCode(code: answer)
                case .password: try await session.verifyWithPassword(answer)
                case .authenticator: try await session.verifyWithTOTP(code: answer)
                case .backupCode: try await session.verifyWithBackupCode(code: answer)
                }
            guard result.status == .complete else {
                let next = methods(result)
                if next.isEmpty { throw AuthFailure.other }
                return next
            }
            // The server reads the confirmation from the token.
            _ = try await Clerk.shared.auth.getToken(Session.GetTokenOptions(skipCache: true))
            return []
        }
    }

    /// Email first, then phone, then the password (`web/components/auth/step-up-flow.ts`).
    private func methods(_ verification: SessionVerification) -> [StepUpMethod] {
        let factors: [Factor]? =
            switch verification.status {
            case .needsFirstFactor: verification.supportedFirstFactors
            case .needsSecondFactor: verification.supportedSecondFactors
            case .complete, .unknown: nil
            }
        let order = ["email_code", "totp", "phone_code", "password", "backup_code"]
        return (factors ?? []).compactMap { factor -> (Int, StepUpMethod)? in
            guard let place = order.firstIndex(of: factor.strategy.rawValue) else { return nil }
            let method: StepUpMethod? =
                switch factor.strategy.rawValue {
                case "email_code": factor.emailAddressId.map { .emailCode(id: $0, address: factor.safeIdentifier ?? "your email") }
                case "phone_code": factor.phoneNumberId.map { .phoneCode(id: $0, number: factor.safeIdentifier ?? "your phone") }
                case "password": .password
                case "totp": .authenticator
                case "backup_code": .backupCode
                default: nil
                }
            return method.map { (place, $0) }
        }
        .sorted { $0.0 < $1.0 }.map(\.1)
    }

    // MARK: Helpers

    /// What the person wanted anyway; `ClerkAuthProvider` tells the app.
    private static func isSignedIn(_ error: ClerkAPIError) -> Bool {
        ["session_exists", "identifier_already_signed_in"].contains(error.code)
    }

    private func current<Value>(_ value: Value?) throws -> Value {
        guard let value else { throw AuthFailure.other }
        return value
    }

    private func run<Value: Sendable>(_ work: @MainActor () async throws -> Value) async throws(AuthFailure) -> Value {
        do { return try await work() } catch {
            let failure = AuthFailure(error)
            if failure == .other, let error = error as? ClerkAPIError {
                logger.error("Clerk refused: \(error.code, privacy: .public)")
            }
            throw failure
        }
    }
}
