import XCTest

@MainActor
class AccountTestCase: XCTestCase {
    private(set) var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    func launch(_ route: String? = nil, as viewer: String, store: String? = nil) {
        app.launchArguments = ["-RCFixtures", viewer] + (route.map { ["-RCRoute", $0] } ?? [])
        if let store { app.launchEnvironment["RC_STORE"] = store }
        app.launch()
    }

    /// With `TEST_RUNNER_RC_PICTURES=/folder scripts/test.sh --ui AccountUITests` the test writes what it sees.
    func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["RC_PICTURES"] else { return }
        // Let a transition end.
        _ = app.wait(for: .notRunning, timeout: 0.6)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }

    func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    func tap(_ id: String, within seconds: Double = 10, file: StaticString = #filePath, line: UInt = #line) {
        let target = element(id)
        XCTAssertTrue(target.waitForExistence(timeout: seconds), "\(id) is not on screen", file: file, line: line)
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true AND isHittable == true"), object: target)
        if XCTWaiter().wait(for: [ready], timeout: 10) != .completed { picture("ui-failed-\(id)") }
        target.tap()
    }

    func assertTitle(_ words: String, within seconds: Double = 10, file: StaticString = #filePath, line: UInt = #line) {
        let isThere = app.staticTexts[words].firstMatch.waitForExistence(timeout: seconds)
        if !isThere { picture("ui-failed-title") }
        XCTAssertTrue(isThere, "\(words) is not on screen", file: file, line: line)
    }

    func type(_ text: String, into id: String) {
        tap(id)
        element(id).typeText(text)
    }

    /// iOS offers a password of its own above the keyboard, and waits for an answer.
    func refuseStrongPassword() {
        guard app.buttons["GenerateStrongPasswordButton"].waitForExistence(timeout: 3) else { return }
        app.buttons["xmark"].firstMatch.tap()
    }
}

/// Sign-in, the set-up and the paywall in fixture mode.
final class AccountUITests: AccountTestCase {
    /// Out, in again with a code for the new phone, and back to where the set-up was.
    func testSignOutAndIn() {
        launch(as: "new-user")
        assertTitle("Welcome, knightowl_88.")
        tap("onboarding-signout")
        picture("ui-signout")
        // The one in the header lies below the question.
        app.buttons.matching(NSPredicate(format: "label == %@", "Sign Out")).allElementsBoundByIndex.last { $0.isHittable }?.tap()
        tap("welcome-signin")
        picture("ui-signin")
        type("nobody@example.com", into: "auth-email")
        picture("ui-signin-typing")
        // The return key leads to the next field.
        app.typeText("\n")
        app.typeText("correct horse")
        picture("ui-signin-password")
        tap("auth-submit")
        XCTAssertTrue(app.buttons["Create an Account"].waitForExistence(timeout: 10))
        picture("ui-signin-unknown")
        element("auth-email").tap()
        element("auth-email").typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30) + "knight@example.com")
        tap("auth-submit")
        assertTitle("Confirm This Device")
        picture("ui-device-code")
        element("auth-code").tap()
        app.typeText("000000")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'expired'")).firstMatch.waitForExistence(timeout: 10))
        picture("ui-device-code-wrong")
        app.typeText("424242")
        assertTitle("Welcome, knightowl_88.")
    }

    /// Every step, then a purchase, then the app.
    func testSetUpWithAPurchase() {
        launch(as: "new-user")
        tap("onboarding-next")
        assertTitle("Bring your games.")
        type("knightowl_88", into: "link-username")
        tap("link-lookup")
        XCTAssertTrue(element("link-found").waitForExistence(timeout: 10))
        picture("ui-link-found")
        tap("onboarding-next")
        assertTitle("Is this you?")
        tap("onboarding-next")
        assertTitle("Where are you now?")
        picture("ui-level-linked")
        tap("onboarding-next")
        assertTitle("What do you want from it?")
        tap("onboarding-next")
        assertTitle("Start your 7-day free trial.")
        tap("plan-buy")
        assertTitle("You’re set.")
        picture("ui-done-linked")
        tap("onboarding-next")
        XCTAssertTrue(element("screen-home").waitForExistence(timeout: 10))
    }

    /// "Not Now" opens the app; the paywall opens later and closes again.
    func testNotNowAndThePaywall() {
        launch("app:onboarding/plan", as: "new-user")
        tap("plan-notnow")
        XCTAssertTrue(element("screen-home").waitForExistence(timeout: 10))
        app.terminate()
        launch("app:paywall/trial_available", as: "non-member", store: "fails")
        tap("paywall-buy")
        XCTAssertTrue(app.staticTexts["Payment didn’t go through. You weren’t charged."].waitForExistence(timeout: 10))
        picture("ui-paywall-failed")
        tap("paywall-close")
        XCTAssertTrue(element("paywall-buy").waitForNonExistence(timeout: 10))
    }

    /// A build that sells nothing names no price, no trial and no button to buy (ARCHITECTURE R11).
    func testNothingForSale() {
        let prices = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '$' OR label CONTAINS[c] 'free trial'"))
        for (route, viewer, id) in [
            ("app:paywall/trial_available", "non-member", "screen-paywall"), ("/settings/membership", "lapsed", "membership-title"),
            ("app:onboarding/plan", "new-user", "onboarding-next"),
        ] {
            launch(route, as: viewer, store: "closed")
            XCTAssertTrue(element(id).waitForExistence(timeout: 10), route)
            picture("ui-closed-\(viewer)")
            XCTAssertEqual(prices.count, 0, route)
            for button in ["paywall-buy", "paywall-restore", "plan-buy", "membership-main", "membership-restore"] {
                XCTAssertFalse(element(button).exists, "\(route): \(button)")
            }
            app.terminate()
        }
    }

    func testCancelAndResume() {
        launch("/settings/membership", as: "member-default")
        tap("membership-other")
        XCTAssertTrue(element("cancel-continue").waitForExistence(timeout: 10))
        picture("ui-cancel-offer")
        tap("cancel-continue")
        tap("cancel-reason-unused")
        picture("ui-cancel-reason")
        app.swipeUp()
        tap("cancel-confirm")
        assertTitle("Membership Cancelled")
        picture("ui-cancel-done")
        tap("cancel-done")
        XCTAssertTrue(app.buttons["Resume Membership"].waitForExistence(timeout: 10))
        picture("ui-cancelling")
    }

    /// A new account: the terms, a code by e-mail, and the set-up.
    func testSignUp() {
        launch(as: "signed-out")
        tap("welcome-signup")
        type("new@example.com\n", into: "auth-email")
        refuseStrongPassword()
        app.typeText("short")
        tap("auth-submit")
        picture("ui-signup-short")
        type("er than before", into: "auth-password")
        tap("auth-submit")
        assertTitle("Check Your Email")
        picture("ui-signup-code")
    }

    /// A new password also signs in.
    func testResetPassword() {
        launch("app:resetPassword", as: "signed-out")
        type("knight@example.com", into: "auth-email")
        tap("auth-submit")
        assertTitle("Choose a New Password")
        element("auth-code").tap()
        app.typeText("424242")
        picture("ui-reset-code")
        refuseStrongPassword()
        app.typeText("correct horse battery")
        tap("auth-submit")
        assertTitle("You’re All Set")
        picture("ui-reset-done")
    }
}
