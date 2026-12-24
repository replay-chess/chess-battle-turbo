import XCTest

/// Sign-in, the set-up and the paywall in fixture mode.
@MainActor
final class AccountUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String? = nil, as viewer: String, store: String? = nil) {
        app.launchArguments = ["-RCFixtures", viewer] + (route.map { ["-RCRoute", $0] } ?? [])
        if let store { app.launchEnvironment["RC_STORE"] = store }
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let target = element(id)
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(id) is not on screen", file: file, line: line)
        let isReady = NSPredicate(format: "isEnabled == true AND isHittable == true")
        expectation(for: isReady, evaluatedWith: target)
        waitForExpectations(timeout: 10)
        target.tap()
    }

    private func assertTitle(_ words: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(app.staticTexts[words].firstMatch.waitForExistence(timeout: 10), "\(words) is not on screen", file: file, line: line)
    }

    private func type(_ text: String, into id: String) {
        tap(id)
        element(id).typeText(text)
    }

    /// Out, in again with a code for the new phone, and back to where the set-up was.
    func testSignOutAndIn() {
        launch(as: "new-user")
        assertTitle("Welcome, knightowl_88.")
        tap("onboarding-signout")
        app.buttons["Sign Out"].allElementsBoundByIndex.last?.tap()
        tap("welcome-signin")
        type("nobody@example.com", into: "auth-email")
        type("correct horse", into: "auth-password")
        tap("auth-submit")
        XCTAssertTrue(app.buttons["Create an Account"].waitForExistence(timeout: 10))
        element("auth-email").tap()
        element("auth-email").typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 30) + "knight@example.com")
        tap("auth-submit")
        assertTitle("Confirm This Device")
        element("auth-code").tap()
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
        tap("onboarding-next")
        assertTitle("Is this you?")
        tap("onboarding-next")
        assertTitle("Where are you now?")
        tap("onboarding-next")
        assertTitle("What do you want from it?")
        tap("onboarding-next")
        assertTitle("Start your 7-day free trial.")
        tap("plan-buy")
        assertTitle("You’re set.")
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
        tap("paywall-close")
        XCTAssertTrue(element("paywall-buy").waitForNonExistence(timeout: 10))
    }

    func testCancelAndResume() {
        launch("/settings/membership", as: "member-default")
        tap("membership-other")
        tap("cancel-continue")
        tap("cancel-reason-unused")
        app.swipeUp()
        tap("cancel-confirm")
        assertTitle("Membership Cancelled")
        tap("cancel-done")
        XCTAssertTrue(app.buttons["Resume Membership"].waitForExistence(timeout: 10))
    }
}
