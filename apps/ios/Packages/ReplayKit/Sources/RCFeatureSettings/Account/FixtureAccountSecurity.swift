#if DEBUG
import Foundation
import RCData

/// Sign-in methods for the fixtures and the tests: a password, Google and Apple; the right code is 424242 and the right
/// password "correct horse". Every sensitive change asks for one confirmation first, as Clerk does.
@MainActor
final class FixtureAccountSecurity: AccountSecurity {
    var methods: SignInMethods
    private(set) var isConfirmed: Bool
    private(set) var renewals = 0
    private var newEmail: String?

    init(email: String? = "maya@example.com", isConfirmed: Bool = false, hasPassword: Bool = true) {
        methods = SignInMethods(
            email: email, hasPassword: hasPassword, providers: [.init(name: "Google", email: email ?? "maya@example.com")])
        self.isConfirmed = isConfirmed
    }

    func beginStepUp() async throws(SecurityFailure) -> StepUpStage {
        isConfirmed ? .done : .first([.emailCode(id: "1", hint: "m•••@example.com"), .password])
    }

    func sendCode(for factor: StepUpFactor, second: Bool) async throws(SecurityFailure) {}

    func confirm(_ factor: StepUpFactor, second: Bool, with secret: String) async throws(SecurityFailure) -> StepUpStage {
        guard secret == (factor == .password ? "correct horse" : "424242") else {
            throw factor == .password ? .wrongPassword : .wrongCode
        }
        isConfirmed = true
        return .done
    }

    func renewToken() async { renewals += 1 }

    func startEmailChange(to email: String) async throws(SecurityFailure) {
        try needConfirmation()
        if email == "taken@example.com" { throw .emailTaken }
        newEmail = email
    }

    func resendEmailCode() async throws(SecurityFailure) {}

    func confirmEmailChange(code: String) async throws(SecurityFailure) {
        guard code == "424242" else { throw .wrongCode }
        methods.email = newEmail
    }

    func savePassword(current: String?, new: String) async throws(SecurityFailure) {
        try needConfirmation()
        if methods.hasPassword, current != "correct horse" { throw .wrongPassword }
        if new == "password1" { throw .weakPassword }
        methods.hasPassword = true
    }

    private func needConfirmation() throws(SecurityFailure) { if !isConfirmed { throw .needsStepUp } }
}
#endif
