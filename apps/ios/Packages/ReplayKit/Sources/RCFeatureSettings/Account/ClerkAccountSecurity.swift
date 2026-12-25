import ClerkKit
import Foundation
import RCData

/// `AccountSecurity` with the signed-in person's Clerk session.
@MainActor
final class ClerkAccountSecurity: AccountSecurity {
    private var newAddress: EmailAddress?

    var methods: SignInMethods {
        guard let user = Clerk.shared.user else { return SignInMethods() }
        let primary = user.emailAddresses.first { $0.id == user.primaryEmailAddressId }
        return SignInMethods(
            email: primary?.emailAddress, hasPassword: user.passwordEnabled,
            providers: user.verifiedExternalAccounts.compactMap { account in
                let name = ["google": "Google", "apple": "Apple"][account.provider.replacingOccurrences(of: "oauth_", with: "")]
                return name.map { .init(name: $0, email: account.emailAddress) }
            })
    }

    // MARK: - Confirming

    func beginStepUp() async throws(SecurityFailure) -> StepUpStage {
        // "second_factor" asks for the second factor of who has one, and for the first of everybody else.
        try await perform { try await Self.session().startVerification(level: .secondFactor) }.stage
    }

    func sendCode(for factor: StepUpFactor, second: Bool) async throws(SecurityFailure) {
        try await perform {
            let session = try Self.session()
            switch factor {
            case .emailCode(let id, _): try await session.sendEmailCode(emailAddressId: id)
            case .phoneCode(let id, _) where second: try await session.sendMfaPhoneCode(phoneNumberId: id)
            case .phoneCode(let id, _): try await session.sendPhoneCode(phoneNumberId: id)
            case .password, .authenticator, .backupCode: break
            }
        }
    }

    func confirm(_ factor: StepUpFactor, second: Bool, with secret: String) async throws(SecurityFailure) -> StepUpStage {
        try await perform {
            let session = try Self.session()
            let code = secret.filter { !$0.isWhitespace }
            return switch factor {
            case .emailCode: try await session.verifyWithEmailCode(code: code)
            case .phoneCode where second: try await session.verifyWithMfaPhoneCode(code: code)
            case .phoneCode: try await session.verifyWithPhoneCode(code: code)
            case .password: try await session.verifyWithPassword(secret)
            case .authenticator: try await session.verifyWithTOTP(code: code)
            case .backupCode: try await session.verifyWithBackupCode(code: code)
            }
        }.stage
    }

    func renewToken() async { _ = try? await Clerk.shared.auth.getToken(Session.GetTokenOptions(skipCache: true)) }

    // MARK: - Email

    func startEmailChange(to email: String) async throws(SecurityFailure) {
        newAddress = try await perform {
            let user = try Self.user()
            // An address that an earlier try left behind is used again: Clerk refuses a second one.
            let left = user.emailAddresses.first { $0.emailAddress.lowercased() == email.lowercased() }
            let address = if let left { left } else { try await user.createEmailAddress(email) }
            return try await address.sendCode()
        }
    }

    func resendEmailCode() async throws(SecurityFailure) {
        try await perform { _ = try await self.newAddress?.sendCode() }
    }

    func confirmEmailChange(code: String) async throws(SecurityFailure) {
        guard let newAddress else { throw .other }
        let old = Clerk.shared.user?.primaryEmailAddressId
        try await perform {
            // A second try after the address was already confirmed goes on with the next step.
            let known = try Self.user().emailAddresses.first { $0.id == newAddress.id }
            if known?.verification?.status != .verified { try await newAddress.verifyCode(code) }
            try await Self.user().update(.init(primaryEmailAddressId: newAddress.id))
        }
        // The old address may stay: it only cannot sign in any more when this works.
        if let old, old != newAddress.id { _ = try? await Clerk.shared.user?.emailAddresses.first { $0.id == old }?.destroy() }
        self.newAddress = nil
    }

    // MARK: - Password

    func savePassword(current: String?, new: String) async throws(SecurityFailure) {
        try await perform {
            try await Self.user().updatePassword(.init(currentPassword: current, newPassword: new, signOutOfOtherSessions: true))
        }
    }

    // MARK: -

    private static func session() throws(SecurityFailure) -> Session {
        guard let session = Clerk.shared.session else { throw .other }
        return session
    }

    private static func user() throws(SecurityFailure) -> User {
        guard let user = Clerk.shared.user else { throw .other }
        return user
    }

    @discardableResult
    private func perform<Value>(_ work: () async throws -> Value) async throws(SecurityFailure) -> Value {
        do {
            return try await work()
        } catch let error as SecurityFailure {
            throw error
        } catch let error as ClerkAPIError {
            throw SecurityFailure(code: error.code, words: error.longMessage ?? error.message)
        } catch let error as URLError where [.notConnectedToInternet, .networkConnectionLost, .timedOut].contains(error.code) {
            throw .offline
        } catch {
            throw .other
        }
    }
}

extension SessionVerification {
    /// Codes first, as these accounts sign in; the second factor: app, text, backup code. Passkeys and company sign-ins
    /// are not offered here.
    fileprivate var stage: StepUpStage {
        switch status {
        case .complete: .done
        case .needsSecondFactor: .second(Self.factors(supportedSecondFactors, order: [.totp, .phoneCode, .backupCode]))
        case .needsFirstFactor, .unknown: .first(Self.factors(supportedFirstFactors, order: [.emailCode, .phoneCode, .password]))
        }
    }

    private static func factors(_ factors: [Factor]?, order: [FactorStrategy]) -> [StepUpFactor] {
        order.flatMap { strategy in
            (factors ?? []).filter { $0.strategy == strategy }.compactMap { factor in
                switch strategy {
                case .emailCode: factor.emailAddressId.map { .emailCode(id: $0, hint: factor.safeIdentifier) }
                case .phoneCode: factor.phoneNumberId.map { .phoneCode(id: $0, hint: factor.safeIdentifier) }
                case .password: .password
                case .totp: .authenticator
                case .backupCode: .backupCode
                default: nil
                }
            }
        }
    }
}
