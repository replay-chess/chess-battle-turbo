import Foundation
import RCData
import Testing
import os

@testable import RCFeatureAuth

/// A server clock that a test moves.
final class MovingClock: ServerClock {
    private let time = OSAllocatedUnfairLock(initialState: 1_000_000.0)
    var nowMs: Double { time.withLock { $0 } }
    func pass(seconds: Double) { time.withLock { $0 += seconds * 1000 } }
}

@MainActor
@Suite("Sign-in flow")
struct AuthFlowTests {
    let gateway = FixtureAuthGateway(pause: .zero)
    let clock = MovingClock()

    private func flow(_ page: AuthFlowModel.Page, home: AuthFlowModel.Page? = .welcome) -> AuthFlowModel {
        AuthFlowModel(page, home: home, gateway: gateway, clock: clock)
    }

    @Test func aNewPhoneIsAskedForACodeAfterThePassword() async {
        let model = flow(.signIn)
        model.email = "  magnus@example.com "
        model.password = "correct horse"
        await model.submit()
        #expect(model.page == .deviceCode(sentTo: "magnus@example.com"))
        #expect(gateway.calls == ["signIn magnus@example.com"])
        #expect(!model.isDone)

        model.code = "424242"
        await model.submit()
        #expect(model.isDone)
        #expect(model.isBusy, "The button waits until the app has changed its root.")
    }

    @Test func nothingIsSentBeforeTheFormIsComplete() async {
        let model = flow(.signIn)
        await model.submit()
        #expect(model.message(for: .email) == "Enter your email address.")
        model.email = "magnus"
        #expect(model.problem == nil, "Typing takes the error away.")
        await model.submit()
        #expect(model.message(for: .email) == "Enter a valid email address.")
        model.email = "magnus@example.com"
        await model.submit()
        #expect(model.message(for: .password) == "Enter your password.")
        #expect(gateway.calls.isEmpty)
    }

    @Test func aWrongPasswordStandsBelowItsField() async {
        let model = flow(.signIn)
        model.email = "magnus@example.com"
        model.password = "wrong"
        await model.submit()
        #expect(model.message(for: .password) == "That password isn’t right. Try again or reset it.")
        #expect(model.page == .signIn)
        #expect(!model.isBusy)
    }

    @Test func anUnknownAddressLeadsToSignUpAndKeepsIt() async throws {
        let model = flow(.signIn)
        model.email = "nobody@example.com"
        model.password = "correct horse"
        await model.submit()
        let link = try #require(model.problem?.link)
        #expect(link.page == .signUp)
        model.show(link.page)
        #expect(model.email == "nobody@example.com")
        #expect(model.password == "correct horse")
    }

    @Test func tooManyTriesLockTheFormForTheTimeTheServiceSays() async {
        let model = flow(.signIn)
        model.email = "locked@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.secondsLocked == 95)
        await model.submit()
        #expect(gateway.calls.count == 1, "A locked form sends nothing.")
        clock.pass(seconds: 94.5)
        #expect(model.secondsLocked == 1)
        clock.pass(seconds: 1)
        #expect(!model.isLocked)
    }

    /// "…, or reset your password.": the way out must be open.
    @Test func aLockedFormStillLeadsToANewPassword() async {
        let model = flow(.signIn)
        model.email = "locked@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.isLocked)
        model.show(.resetEmail)
        #expect(!model.isLocked)
        model.email = "magnus@example.com"
        await model.submit()
        #expect(model.page == .resetPassword(sentTo: "magnus@example.com"))
        model.show(.signIn)
        #expect(model.isLocked, "The other form is still locked.")
    }

    /// X while the service is still thinking: its answer must not pull the person back.
    @Test func anAnswerAfterCloseIsForNobody() async {
        for (email, password) in [("magnus@example.com", "correct horse"), ("magnus@example.com", "wrong")] {
            let slow = FixtureAuthGateway(pause: .milliseconds(60))
            let model = AuthFlowModel(.signIn, home: .welcome, gateway: slow, clock: clock)
            model.email = email
            model.password = password
            let running = Task { await model.submit() }
            while model.work == nil { await Task.yield() }
            #expect(model.close())
            #expect(!model.isBusy)
            await running.value
            #expect(model.page == .welcome)
            #expect(model.problem == nil)
            #expect(!model.isBusy)
        }
    }

    /// The password is changed and the session exists: the app must open although nobody reads "You’re All Set".
    @Test func aNewPasswordCountsAfterClose() async {
        let slow = FixtureAuthGateway(pause: .milliseconds(60))
        let model = AuthFlowModel(.resetEmail, home: .welcome, gateway: slow, clock: clock)
        model.email = "magnus@example.com"
        await model.submit()
        model.code = "424242"
        model.password = "long enough"
        let running = Task { await model.submit() }
        while model.work == nil { await Task.yield() }
        #expect(model.close())
        await running.value
        #expect(slow.calls.last == "enter")
        #expect(model.page == .welcome)
    }

    @Test func signUpProvesTheAddressAndCanChangeIt() async {
        let model = flow(.signUp)
        model.email = "magnsu@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.page == .verifyEmail(sentTo: "magnsu@example.com"))
        #expect(model.secondsToNextCode == 60)

        model.changeEmail()
        #expect(model.page == .signUp)
        #expect(model.password == "correct horse")
        model.email = "magnus@example.com"
        await model.submit()
        #expect(model.page == .verifyEmail(sentTo: "magnus@example.com"))
        #expect(gateway.calls.last == "changeSignUp magnus@example.com", "The same sign-up goes on.")

        model.code = "111111"
        await model.submit()
        #expect(model.message(for: .code) == "That code doesn’t match. Check the latest email and try again.")
        model.code = "424242"
        #expect(model.problem == nil)
        await model.submit()
        #expect(model.isDone)
    }

    @Test func aNewCodeCanBeAskedForAfterAMinuteOrWhenTheOldOneExpired() async {
        let model = flow(.signUp)
        model.email = "magnus@example.com"
        model.password = "correct horse"
        await model.submit()
        await model.resend()
        #expect(!gateway.calls.contains("sendSignUpCode"))
        clock.pass(seconds: 61)
        await model.resend()
        #expect(gateway.calls.last == "sendSignUpCode")
        #expect(model.secondsToNextCode == 60)

        model.code = "000000"
        await model.submit()
        #expect(model.message(for: .code) == "This code has expired. Send a new one below.")
        #expect(model.secondsToNextCode == 0)
    }

    @Test func aTakenAddressLeadsToSignIn() async {
        let model = flow(.signUp)
        model.email = "taken@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.problem?.link?.page == .signIn)
        #expect(model.message(for: .email) == "An account already uses this email.")
    }

    @Test func aNewPasswordIsReadBeforeTheAppGoesOn() async {
        let model = flow(.resetEmail)
        model.email = "magnus@example.com"
        await model.submit()
        #expect(model.page == .resetPassword(sentTo: "magnus@example.com"))
        model.code = "424242"
        model.password = "short"
        await model.submit()
        #expect(model.message(for: .password) == "Use 8 or more characters. Common passwords aren’t allowed.")
        model.password = "long enough"
        await model.submit()
        #expect(model.page == .resetDone)
        #expect(!gateway.calls.contains("enter"))
        await model.submit()
        #expect(gateway.calls.last == "enter")
        #expect(model.isDone)
    }

    @Test func leavingTheLastPageGoesOnToo() async {
        let model = flow(.resetDone)
        model.left()
        #expect(gateway.calls == ["enter"])
    }

    @Test func anAccountOfGoogleHasNoPasswordToReset() async {
        let model = flow(.resetEmail)
        model.email = "google@example.com"
        await model.submit()
        #expect(model.message(for: .email) == "This account has no password to reset.")
        await model.start()
        await model.submit()
        #expect(model.message(for: .email) == "This account signs in with Google or Apple and has no password to reset.")
    }

    /// Apple is off on this instance: nobody is sent to a button that is not there.
    @Test func onlyTheWaysThatAreThereAreNamed() async {
        gateway.offered = [.google]
        let model = flow(.signIn)
        await model.start()
        model.email = "google@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.message(for: .password) == "This account uses Google. Continue with Google.")
    }

    /// Our own instances want different lengths, and the service only says so when a password is too short.
    @Test func theLengthOfTheInstanceIsRemembered() async {
        let model = flow(.signUp)
        #expect(model.passwordMinimum == 8)
        model.email = "magnus@example.com"
        model.password = "eleven char"
        gateway.nextFailure = .weakPassword(minimum: 15)
        await model.submit()
        #expect(model.message(for: .password) == "Use 15 or more characters. Common passwords aren’t allowed.")
        #expect(model.passwordMinimum == 15)
        gateway.nextFailure = .weakPassword(minimum: nil)
        await model.submit()
        #expect(model.message(for: .password) == "Use 15 or more characters. Common passwords aren’t allowed.")
    }

    @Test func aClosedGoogleSheetIsNoFault() async {
        let model = flow(.signIn)
        gateway.nextFailure = .cancelled
        await model.signIn(with: .google)
        #expect(model.message(for: nil) == "Google sign-in was cancelled.")
        await model.signIn(with: .google)
        #expect(model.isDone)
    }

    @Test func onlyTheWaysOfThisInstanceAreOffered() async {
        gateway.offered = [.google]
        let model = flow(.signIn)
        #expect(model.providers == nil)
        await model.start()
        #expect(model.providers == [.google])
    }

    @Test func closeLeadsHomeOrOutOfTheCover() {
        let root = flow(.signIn)
        #expect(root.close())
        #expect(root.page == .welcome)
        #expect(!flow(.signIn, home: nil).close())
    }

    @Test func noConnectionStandsAboveTheForm() async {
        let model = flow(.signIn)
        model.email = "offline@example.com"
        model.password = "correct horse"
        await model.submit()
        #expect(model.message(for: nil) == "Couldn’t reach the sign-in service. Check your connection and try again.")
    }
}

@Suite("Errors of the sign-in service")
struct AuthFailureTests {
    @Test(arguments: [
        ("user_locked", AuthFailure.tooManyAttempts(seconds: 30)), ("too_many_requests", .tooManyAttempts(seconds: 30)),
        ("form_password_incorrect", .wrongPassword), ("form_identifier_not_found", .unknownEmail),
        ("strategy_for_user_invalid", .noPassword), ("form_identifier_exists", .emailTaken),
        ("form_password_pwned", .weakPassword(minimum: nil)), ("form_code_incorrect", .wrongCode),
        ("verification_expired", .expiredCode), ("verification_failed", .codeUsedUp), ("something_new", .other),
    ])
    func codes(_ code: String, _ failure: AuthFailure) { #expect(AuthFailure(code: code) == failure) }

    @Test func theLengthThatTheInstanceWants() {
        let failure = AuthFailure(code: "form_password_length_too_short", text: "Passwords must be 15 characters or more.")
        #expect(failure == .weakPassword(minimum: 15))
        #expect(failure.message == "Use 15 or more characters. Common passwords aren’t allowed.")
    }

    @Test func theFieldDecides() {
        #expect(AuthFailure(code: "form_param_nil", field: "password") == .passwordMissing)
        #expect(AuthFailure(code: "form_param_nil", field: "email_address") == .emailMissing)
        #expect(AuthFailure(code: "form_param_format_invalid", field: "email_address") == .invalidEmail)
        #expect(AuthFailure(code: "form_param_format_invalid", field: "code") == .wrongCode)
    }

    @Test func theNetwork() {
        #expect(AuthFailure(URLError(.notConnectedToInternet)) == .unreachable)
        #expect(AuthFailure(CancellationError()) == .cancelled)
    }

    /// The words follow the house style: no exclamation mark, a full stop at the end.
    @Test func words() {
        let all: [AuthFailure] = [
            .cancelled, .wrongPassword, .unknownEmail, .noPassword, .emailTaken, .weakPassword(minimum: nil), .invalidEmail, .emailMissing,
            .passwordMissing, .wrongCode, .expiredCode, .codeUsedUp, .tooManyAttempts(seconds: 1), .unreachable, .other,
        ]
        for failure in all {
            #expect(failure.message.hasSuffix("."))
            #expect(!failure.message.contains("!") && !failure.message.contains("'"))
        }
    }
}

@MainActor
@Suite("Confirm It’s You")
struct StepUpTests {
    let gateway = FixtureAuthGateway(pause: .zero)

    @Test func theCodeIsSentAtOnceAndConfirms() async {
        let model = StepUpModel(purpose: "delete your account", gateway: gateway)
        await model.start()
        #expect(gateway.calls == ["startStepUp", "sendStepUpCode"])
        #expect(model.lead == "To delete your account, confirm it’s you. We sent a 6-digit code to k•••@example.com.")
        model.answer = "111111"
        await model.confirm()
        #expect(model.problem == "That code isn’t right. Check it and try again.")
        #expect(model.answer.isEmpty, "The next code is typed at once.")
        model.answer = "424242"
        #expect(model.problem == nil)
        await model.confirm()
        #expect(model.state == .confirmed)
    }

    @Test func anotherWay() async {
        let model = StepUpModel(purpose: "change your email", gateway: gateway)
        await model.start()
        model.showChoices()
        #expect(model.state == .choosing)
        await model.choose(.password)
        #expect(model.state == .asking(.password))
        model.answer = "wrong"
        await model.confirm()
        #expect(model.problem == "That password isn’t right.")
    }

    @Test func anAccountWithoutAWay() async {
        gateway.stepUpMethods = []
        let model = StepUpModel(purpose: "delete your account", gateway: gateway)
        await model.start()
        #expect(model.state == .unavailable)
    }

    @Test func aServiceThatDoesNotAnswer() async {
        gateway.nextFailure = .unreachable
        let model = StepUpModel(purpose: "delete your account", gateway: gateway)
        await model.start()
        guard case .failed = model.state else {
            Issue.record("not failed")
            return
        }
        await model.start()
        #expect(model.state == .asking(.emailCode(id: "idn_1", address: "k•••@example.com")))
    }

    /// `confirmed(to:)` of the contract: asks once, runs once more, and says what a closed sheet means.
    @Test func theCallIsRepeatedAfterTheConfirmation() async throws {
        var runs = 0
        func work() async throws(APIError) -> Int {
            runs += 1
            if runs == 1 { throw APIError(code: .reverificationRequired) }
            return runs
        }
        #expect(try await Fixed(answer: .confirmed).confirmed(to: "delete your account", work) == 2)
        runs = 0
        await #expect(throws: APIError.self) { _ = try await Fixed(answer: .cancelled).confirmed(to: "delete your account", work) }
        #expect(runs == 1)
    }

    private struct Fixed: StepUpProviding {
        let answer: StepUpAnswer
        func confirm(to purpose: String) async -> StepUpAnswer { answer }
    }
}
