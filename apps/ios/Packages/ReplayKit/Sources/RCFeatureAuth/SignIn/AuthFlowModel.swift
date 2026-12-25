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
    /// The shortest password this instance takes, as far as we know: it only says so when one is too short.
    private(set) var passwordMinimum = AuthFailure.usualMinimum
    /// Milliseconds on the server's clock. Each part of the flow has its own: somebody who may not try another password for a
    /// while can still ask for a new one, which is what the note above the form tells them to do.
    private var locks: [Part: Double] = [:]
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
    /// Which answer still counts: X and the next attempt make the earlier ones worthless.
    private var attempt = 0
    private var isOnScreen = true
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

    private enum Part { case signIn, signUp, reset }

    private var part: Part {
        switch page {
        case .welcome, .signIn, .deviceCode: .signIn
        case .signUp, .verifyEmail: .signUp
        case .resetEmail, .resetPassword, .resetDone: .reset
        }
    }

    var isBusy: Bool { work != nil || isDone }
    var lockedUntil: Double? { locks[part] }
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
        attempt += 1
        work = nil
        show(home)
        return true
    }

    func appeared() { isOnScreen = true }

    /// The screen went away while it still had something to say.
    func left() {
        isOnScreen = false
        if page == .resetDone { gateway.enter() }
    }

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
            try await gateway.signIn(email: email, password: password)
        } then: { [self] in take($0) }
    }

    private func signUp() async {
        guard hasEmail(), hasPassword("Choose a password.") else { return }
        let (email, password) = (email, password)
        await run(.form) { [self] () async throws(AuthFailure) -> AuthStep in
            guard let waiting = waitingSignUp, waiting.password == password else { return try await gateway.signUp(email: email, password: password) }
            if waiting.email != email { try await gateway.changeSignUp(email: email) } else { try await gateway.sendSignUpCode() }
            return .verifyEmail(sentTo: email)
        } then: { [self] in
            take($0)
            waitingSignUp = (email, password)
        }
    }

    func signIn(with provider: AuthProvider) async {
        guard !isBusy else { return }
        problem = nil
        await run(.provider(provider)) { [self] () async throws(AuthFailure) in
            try await gateway.signIn(with: provider)
        } then: { [self] in take($0) }
    }

    private func confirm(_ check: @MainActor () async throws(AuthFailure) -> Void) async {
        guard hasCode() else { return }
        await run(.form, check) { [self] in isDone = true }
    }

    private func startReset() async {
        guard hasEmail() else { return }
        let email = email
        await run(.form) { [self] () async throws(AuthFailure) in
            try await gateway.startReset(email: email)
        } then: { [self] in
            password = ""
            page = .resetPassword(sentTo: email)
            codeWasSent()
        }
    }

    private func finishReset() async {
        guard hasCode(), hasPassword("Choose a password.") else { return }
        await run(.form) { [self] () async throws(AuthFailure) in
            try await gateway.finishReset(code: code, password: password)
        } then: { [self] in
            password = ""
            page = .resetDone
            if !isOnScreen { gateway.enter() }
        } late: { [self] in
            // The password is changed and the person is signed in: nobody is left to press "Continue".
            gateway.enter()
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
            default: break
            }
        } then: { [self] in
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

    /// `then`: the answer, as long as the person still waits for it. `late`: they left with X.
    private func run<Answer: Sendable>(
        _ kind: Work, _ ask: @MainActor () async throws(AuthFailure) -> Answer, then: @MainActor (Answer) -> Void,
        late: @MainActor () -> Void = {}
    ) async {
        attempt += 1
        let mine = attempt
        work = kind
        do throws(AuthFailure) {
            let answer = try await ask()
            guard mine == attempt else { return late() }
            then(answer)
        } catch {
            guard mine == attempt else { return }
            show(error, after: kind)
        }
        work = nil
    }

    private func show(_ failure: AuthFailure, after kind: Work) {
        switch failure {
        case .cancelled:
            if case .provider(let provider) = kind { problem = Problem(message: "\(provider.name) sign-in was cancelled.") }
        case .tooManyAttempts(let seconds):
            locks[part] = clock.nowMs + Double(max(1, seconds)) * 1000
        case .wrongPassword: problem = Problem(field: .password, message: failure.message, link: .init(title: "Reset Password", page: .resetEmail))
        case .unknownEmail:
            problem = Problem(field: .email, message: failure.message, link: .init(title: "Create an Account", page: .signUp))
        case .emailTaken: problem = Problem(field: .email, message: failure.message, link: .init(title: "Sign In Instead", page: .signIn))
        case .noPassword where page == .resetEmail:
            let ways = otherWays.isEmpty ? "" : " signs in with \(otherWays) and"
            problem = Problem(field: .email, message: "This account\(ways) has no password to reset.")
        case .noPassword: problem = Problem(field: .password, message: noPassword)
        case .weakPassword(let minimum):
            if let minimum { passwordMinimum = minimum }
            problem = Problem(field: .password, message: AuthFailure.weakPassword(minimum: passwordMinimum).message)
        case .passwordMissing: problem = Problem(field: .password, message: failure.message)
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

    /// "Google or Apple", of those this instance offers.
    private var otherWays: String { (providers ?? []).map(\.name).joined(separator: " or ") }

    private var noPassword: String {
        switch providers?.count ?? 0 {
        case 0: "This account has no password. Sign in the way you signed up."
        case 1: "This account uses \(otherWays). Continue with \(otherWays)."
        default: "This account uses \(otherWays). Continue with one of them."
        }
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
