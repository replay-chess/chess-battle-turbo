import Foundation
import Observation
import RCData

/// Everything from "Create Account" to a session (AU1 to AU5): one model for all pages, so that a typed address is not
/// lost on the way from one to the other.
@MainActor @Observable
final class AuthFlowModel {
    enum Page: Hashable {
        /// The first screen of somebody who is signed out.
        case welcome
        case signIn
        case signUp
        /// The code that proves the address of a new account.
        case verifyEmail(sentTo: String)
        /// The code that proves a new phone.
        case deviceCode(sentTo: String)
        case resetEmail
        case resetPassword(sentTo: String)
        case resetDone
    }

    enum Field: Hashable { case email, password, code }

    /// An error below a field, or above the form when `field` is nil. `link`: the page that helps.
    struct Problem: Hashable {
        struct Link: Hashable {
            var title: String
            var page: Page
        }
        var field: Field?
        var message: String
        var link: Link?
    }

    enum Work: Hashable {
        case form
        case provider(AuthProvider)
        case resend
    }

    private(set) var page: Page
    private(set) var work: Work?
    private(set) var problem: Problem?
    /// Nil until the service has answered.
    private(set) var providers: [AuthProvider]?
    /// Signed in: the app is about to change its root.
    private(set) var isDone = false
    /// Milliseconds on the server's clock.
    private(set) var lockedUntil: Double?
    private(set) var nextCodeAt: Double?
    /// Counts seconds while one of the two times above runs, so that the views draw them again.
    private var tick = 0

    var email = "" { didSet { clear(.email, email != oldValue) } }
    var password = "" { didSet { clear(.password, password != oldValue) } }
    var code = "" { didSet { clear(.code, code != oldValue) } }

    private let gateway: any AuthGateway
    private let clock: any ServerClock
    /// The page that X leads to; nil closes the cover.
    private let home: Page?
    /// The sign-up that waits for its code: another address changes it, a new password starts a new one.
    private var waitingSignUp: (email: String, password: String)?

    static let resendWait = 60
    static let codeLength = 6

    /// `home`: `.welcome` where the flow is the app's first screen.
    init(_ page: Page, home: Page?, gateway: any AuthGateway, clock: any ServerClock) {
        self.page = page
        self.home = home
        self.gateway = gateway
        self.clock = clock
    }

    // MARK: What the view asks

    var isBusy: Bool { work != nil || isDone }
    var secondsLocked: Int { seconds(until: lockedUntil, atMost: 3599) }
    var isLocked: Bool { secondsLocked > 0 }
    var secondsToNextCode: Int { seconds(until: nextCodeAt, atMost: Self.resendWait) }

    private func seconds(until end: Double?, atMost most: Int) -> Int {
        _ = tick
        guard let end else { return 0 }
        let now = clock.nowMs
        return min(max(0, Int(((end - now) / 1000).rounded(.up))), most)
    }

    func message(for field: Field?) -> String? { problem?.field == field ? problem?.message : nil }

    func countDown() async {
        while secondsLocked > 0 || secondsToNextCode > 0 {
            guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            tick += 1
        }
    }

    /// "1:05"
    static func clockText(_ seconds: Int) -> String { "\(seconds / 60):\(seconds % 60 < 10 ? "0" : "")\(seconds % 60)" }

    // MARK: Moves

    func start() async {
        guard providers == nil else { return }
        providers = await gateway.providers()
    }

    func show(_ next: Page) {
        guard next != page, !isBusy else { return }
        page = next
        problem = nil
        code = ""
        if next != .signUp, next != .signIn { password = "" }
    }

    /// X. False: there is nowhere to go inside the flow, so the cover closes.
    func close() -> Bool {
        if page == .resetDone { gateway.enter() }
        guard let home, page != home else { return false }
        work = nil
        show(home)
        return true
    }

    /// The screen went away while it still had something to say.
    func left() { if page == .resetDone { gateway.enter() } }

    private func clear(_ field: Field, _ changed: Bool) { if changed, problem?.field == field { problem = nil } }

    // MARK: The forms

    /// The main button of the page, the return key, and the sixth digit.
    func submit() async {
        guard !isBusy, !isLocked else { return }
        problem = nil
        email = email.trimmingCharacters(in: .whitespacesAndNewlines)
        switch page {
        case .welcome: break
        case .signIn: await signIn()
        case .signUp: await signUp()
        case .verifyEmail: await confirm { [self] () async throws(AuthFailure) in try await gateway.confirmSignUp(code: code) }
        case .deviceCode: await confirm { [self] () async throws(AuthFailure) in try await gateway.confirmDevice(code: code) }
        case .resetEmail: await startReset()
        case .resetPassword: await finishReset()
        case .resetDone:
            isDone = true
            gateway.enter()
        }
    }

    private func signIn() async {
        guard hasEmail(), hasPassword("Enter your password.") else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            take(try await gateway.signIn(email: email, password: password))
        }
    }

    private func signUp() async {
        guard hasEmail(), hasPassword("Choose a password.") else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            if let waiting = waitingSignUp, waiting.password == password {
                if waiting.email != email { try await gateway.changeSignUp(email: email) } else { try await gateway.sendSignUpCode() }
                take(.verifyEmail(sentTo: email))
            } else {
                take(try await gateway.signUp(email: email, password: password))
            }
            waitingSignUp = (email, password)
        }
    }

    func signIn(with provider: AuthProvider) async {
        guard !isBusy else { return }
        problem = nil
        await run(.provider(provider)) { [self] () async throws(AuthFailure) in take(try await gateway.signIn(with: provider)) }
    }

    private func confirm(_ check: @MainActor () async throws(AuthFailure) -> Void) async {
        guard hasCode() else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            try await check()
            isDone = true
        }
    }

    private func startReset() async {
        guard hasEmail() else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            try await gateway.startReset(email: email)
            password = ""
            page = .resetPassword(sentTo: email)
            codeWasSent()
        }
    }

    private func finishReset() async {
        guard hasCode(), hasPassword("Choose a password.") else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            try await gateway.finishReset(code: code, password: password)
            password = ""
            page = .resetDone
        }
    }

    func resend() async {
        guard !isBusy, secondsToNextCode == 0 else { return }
        problem = nil
        await run(.resend) { [self] () async throws(AuthFailure) in
            switch page {
            case .verifyEmail: try await gateway.sendSignUpCode()
            case .deviceCode: try await gateway.sendDeviceCode()
            case .resetPassword(let email): try await gateway.startReset(email: email)
            default: return
            }
            code = ""
            codeWasSent()
        }
    }

    /// Back to the form with the address in it.
    func changeEmail() {
        switch page {
        case .verifyEmail: show(.signUp)
        case .deviceCode: show(.signIn)
        case .resetPassword: show(.resetEmail)
        default: break
        }
    }

    // MARK: Answers

    private func take(_ step: AuthStep) {
        switch step {
        case .done: isDone = true
        case .verifyEmail(let address):
            page = .verifyEmail(sentTo: address)
            codeWasSent()
        case .deviceCode(let address):
            page = .deviceCode(sentTo: address)
            codeWasSent()
        }
    }

    private func codeWasSent() { nextCodeAt = clock.nowMs + Double(Self.resendWait) * 1000 }

    private func run(_ kind: Work, _ body: @MainActor () async throws(AuthFailure) -> Void) async {
        work = kind
        defer { work = nil }
        do { try await body() } catch { show(error, after: kind) }
    }

    private func show(_ failure: AuthFailure, after kind: Work) {
        switch failure {
        case .cancelled:
            if case .provider(let provider) = kind { problem = Problem(message: "\(provider.name) sign-in was cancelled.") }
        case .tooManyAttempts(let seconds):
            lockedUntil = clock.nowMs + Double(max(1, seconds)) * 1000
        case .wrongPassword: problem = Problem(field: .password, message: failure.message, link: .init(title: "Reset Password", page: .resetEmail))
        case .unknownEmail:
            problem = Problem(field: .email, message: failure.message, link: .init(title: "Create an Account", page: .signUp))
        case .emailTaken: problem = Problem(field: .email, message: failure.message, link: .init(title: "Sign In Instead", page: .signIn))
        case .noPassword where page == .resetEmail:
            problem = Problem(field: .email, message: "This account signs in with Google or Apple. It has no password to reset.")
        case .noPassword, .passwordMissing, .weakPassword: problem = Problem(field: .password, message: failure.message)
        case .invalidEmail, .emailMissing: problem = Problem(field: .email, message: failure.message)
        case .wrongCode, .expiredCode, .codeUsedUp:
            // Six empty boxes for the next try.
            code = ""
            problem = Problem(field: .code, message: failure.message)
        case .unreachable, .other: problem = Problem(message: failure.message)
        }
        // A fresh code can be asked for at once when this one is worthless.
        if failure == .expiredCode || failure == .codeUsedUp { nextCodeAt = nil }
    }

    // MARK: Before anything is sent

    private func hasEmail() -> Bool {
        guard !email.isEmpty else { return refuse(.email, AuthFailure.emailMissing.message) }
        let parts = email.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, parts[1].contains("."), !email.contains(where: \.isWhitespace) else {
            return refuse(.email, AuthFailure.invalidEmail.message)
        }
        return true
    }

    private func hasPassword(_ message: String) -> Bool { password.isEmpty ? refuse(.password, message) : true }

    private func hasCode() -> Bool {
        code.count == Self.codeLength ? true : refuse(.code, code.isEmpty ? "Enter the code from the email." : "The code has 6 digits.")
    }

    private func refuse(_ field: Field, _ message: String) -> Bool {
        problem = Problem(field: field, message: message)
        return false
    }
}
