import XCTest

/// Sign-up, set-up, sign-in and a new password against a real server, with an address that is thrown away afterwards.
/// Skipped unless there is one:
///
///     TEST_RUNNER_RC_LIVE_EMAIL="e2e-iosauth-<run>+clerk_test@…" TEST_RUNNER_RC_LIVE_PASSWORD=… \
///         scripts/test.sh --ui AccountLiveUITests
///
/// The code of Clerk's test addresses is always 424242, and nothing is sent.
final class AccountLiveUITests: AccountTestCase {
    func testANewPerson() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let email = environment["RC_LIVE_EMAIL"], let password = environment["RC_LIVE_PASSWORD"] else {
            throw XCTSkip("no address")
        }
        app.launchArguments = ["-RCServer", environment["RC_SERVER"] ?? "local"]
        app.launch()

        // Whoever a run before this one left behind.
        if element("onboarding-signout").waitForExistence(timeout: 15) { signOut() }

        // A new account.
        tap("welcome-signup", within: 40)
        type("\(email)\n", into: "auth-email")
        refuseStrongPassword()
        app.typeText("tooshort\n")
        XCTAssertTrue(text("or more characters. Common").waitForExistence(timeout: 20), "The real minimum comes from the server.")
        picture("live-1-short")
        app.buttons["auth-submit"].firstMatch.swipeUp()
        element("auth-password").tap()
        refuseStrongPassword()
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + password)
        tap("auth-submit")
        assertTitle("Check Your Email", within: 30)
        element("auth-code").tap()
        app.typeText("111111")
        XCTAssertTrue(text("code").waitForExistence(timeout: 20))
        picture("live-2-code")
        app.typeText("424242")

        // The set-up.
        XCTAssertTrue(text("Welcome, ").waitForExistence(timeout: 40))
        picture("live-3-welcome")
        tap("onboarding-next")
        type("no-such-player-4711-x", into: "link-username")
        tap("link-lookup")
        XCTAssertTrue(element("link-problem").waitForExistence(timeout: 30))
        picture("live-4-unknown")
        tap("onboarding-skip")
        assertTitle("Where are you now?")
        tap("level-r1200_1600")
        tap("onboarding-next")
        assertTitle("What do you want from it?")
        tap("goal-improve_endgames")
        // Time for the save.
        _ = app.wait(for: .notRunning, timeout: 3)

        // Out, a wrong password, and in again where the set-up was.
        signOut()
        tap("welcome-signin", within: 30)
        type("\(email)\n", into: "auth-email")
        app.typeText("not this password\n")
        XCTAssertTrue(text("password").waitForExistence(timeout: 20))
        picture("live-5-wrong-password")

        // A new password.
        app.buttons["Forgot Password?"].firstMatch.tap()
        assertTitle("Reset Password")
        tap("auth-submit")
        assertTitle("Choose a New Password", within: 30)
        element("auth-code").tap()
        app.typeText("424242")
        refuseStrongPassword()
        app.typeText("\(password)-2")
        tap("auth-submit")
        assertTitle("You’re All Set", within: 30)
        picture("live-6-reset")
        tap("auth-submit")
        assertTitle("What do you want from it?", within: 40)
        picture("live-7-goals-again")
        XCTAssertTrue(element("goal-improve_endgames").isSelected, "What was chosen before is kept.")

        // The plan, and the app without one.
        tap("onboarding-next")
        XCTAssertTrue(element("plan-notnow").waitForExistence(timeout: 30))
        _ = app.wait(for: .notRunning, timeout: 3)
        picture("live-8-plan")
        tap("plan-notnow")
        XCTAssertTrue(element("screen-home").waitForExistence(timeout: 20))
        XCUIDevice.shared.press(.home)
        _ = app.wait(for: .runningBackground, timeout: 5)
        app.activate()
        XCTAssertTrue(element("screen-home").waitForExistence(timeout: 20))

        // The next start does not ask again.
        app.terminate()
        app.launchArguments += ["-RCRoute", "/settings/membership"]
        app.launch()
        XCTAssertTrue(element("membership-title").waitForExistence(timeout: 40))
        picture("live-9-membership")
    }

    private func signOut() {
        tap("onboarding-signout")
        app.buttons.matching(NSPredicate(format: "label == %@", "Sign Out")).allElementsBoundByIndex.last { $0.isHittable }?.tap()
    }

    private func text(_ part: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch
    }
}
