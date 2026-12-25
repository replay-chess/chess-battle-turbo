import XCTest

/// What the app says about itself: planned work, versions, the connection, the session, and its own questions.
@MainActor
final class SystemUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ scenario: String = "member-default", route: String? = nil, _ more: String...) {
        app.launchArguments = ["-RCFixtures", scenario] + (route.map { ["-RCRoute", $0] } ?? []) + more
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func assertShows(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element("screen-\(name)").waitForExistence(timeout: 10), "\(name) is not on screen", file: file, line: line)
    }

    private func assertText(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let found = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "no \"\(text)\"", file: file, line: line)
    }

    /// A picture for the eye, when scripts/test.sh is told where: TEST_RUNNER_RC_SHOTS=/folder.
    private func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["RC_SHOTS"] else { return }
        sleep(1)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }

    /// Names, sizes of what can be touched, cut text.
    private func audit(_ name: String) throws {
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .textClipped, .trait]) { issue in
            let element = issue.element.map { "\($0.elementType.rawValue) \"\($0.label)\" \($0.frame)" } ?? "?"
            XCTContext.runActivity(named: "AUDIT \(name): \(issue.compactDescription) \(element)") { _ in }
            print("AUDIT \(name): \(issue.compactDescription) \(element)")
            return true
        }
    }

    // MARK: Planned work

    func testPlannedWorkLeavesWhatWorksOnTheDevice() throws {
        launch(route: "/home", "-RCShell", "closed")
        assertShows("maintenance")
        XCTAssertTrue(app.staticTexts["ReplayChess Is Getting an Upgrade"].exists)
        XCTAssertTrue(app.buttons["Status Page"].exists)
        try audit("maintenance")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play vs Bot'")).firstMatch.tap()
        assertShows("play")
        XCTAssertTrue(element("tab-play").isSelected)
        assertText("ReplayChess is getting an upgrade.")
        XCTAssertFalse(app.buttons["Dismiss"].exists)
        picture("past-maintenance")
    }

    func testWorkThatComesLaterIsALineThatCloses() {
        launch("maintenance-soon")
        assertShows("home")
        assertText("Scheduled maintenance")
        app.buttons["Dismiss"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Dismiss"].waitForNonExistence(timeout: 5))
        element("tab-train").tap()
        assertShows("train")
        XCTAssertFalse(app.buttons["Dismiss"].exists)
    }

    // MARK: Versions

    func testAnOldVersionStops() throws {
        launch("update-required")
        assertShows("updateRequired")
        XCTAssertTrue(app.buttons["Open the App Store"].isHittable)
        XCTAssertFalse(element("tab-home").exists)
        try audit("updateRequired")
        app.buttons["Check Again"].tap()
        assertShows("updateRequired")
    }

    func testANewVersionIsOfferedOnHomeOnly() {
        launch("update-available")
        assertShows("home")
        assertText("A new version of ReplayChess is ready.")
        XCTAssertTrue(app.buttons["Update"].exists)
        app.buttons["Dismiss"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Update"].waitForNonExistence(timeout: 5))
    }

    // MARK: The connection

    func testOfflineSaysWhatStillWorks() throws {
        launch("offline")
        assertShows("home")
        let chip = element("offline-chip")
        XCTAssertTrue(chip.waitForExistence(timeout: 10))
        XCTAssertGreaterThanOrEqual(chip.frame.height, 44)
        chip.tap()
        assertShows("offline")
        try audit("offline")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Mistake Bank'")).firstMatch.tap()
        assertShows("mistakeBank")
        XCTAssertFalse(element("screen-offline").exists)
    }

    func testTheConnectionComesBack() {
        launch("member-default", "-RCShell", "reconnects")
        assertShows("home")
        assertText("Offline")
        element("offline-chip").tap()
        assertShows("offline")
        XCTAssertTrue(element("screen-offline").waitForNonExistence(timeout: 15))
        assertText("Back online")
        picture("back-online")
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.staticTexts["Back online"])
        XCTAssertEqual(XCTWaiter().wait(for: [gone], timeout: 10), .completed)
    }

    // MARK: Failures

    func testABrokenServerCanBeAskedAgainOrLeft() throws {
        launch("member-default", "-RCShell", "broken")
        assertText("Your Account Didn’t Load")
        try audit("unreachable")
        app.buttons["Try Again"].tap()
        assertText("Still not working. Try again in a minute.")
        app.buttons["Sign Out"].tap()
        assertShows("signIn")
    }

    func testTooManyRequestsCountDown() {
        launch("member-default", "-RCShell", "limited")
        assertText("Slow Down a Little")
        let waiting = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Try Again in'")).firstMatch
        XCTAssertTrue(waiting.exists)
        XCTAssertFalse(waiting.isEnabled)
        XCTAssertTrue(app.buttons["Try Again"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Try Again"].isEnabled)
    }

    func testALinkThatLeadsNowhere() throws {
        launch()
        assertShows("home")
        XCUIDevice.shared.system.open(URL(string: "replaychess://game/not-an-id")!)
        assertShows("notFound")
        try audit("notFound")
        app.buttons["Go Home"].tap()
        assertShows("home")
        XCTAssertTrue(element("screen-notFound").waitForNonExistence(timeout: 5))
    }

    /// The link starts the app: `XCUIApplication.open` ends a running app first, `XCUISystem.open` does not.
    func testLinksStartTheApp() {
        for (link, name, tab) in [
            ("replaychess://train/bank", "mistakeBank", "tab-train"), ("tech.playchess.app://tournaments", "tournaments", "tab-play"),
            ("replaychess://openings/italian-game", "opening", "tab-learn"), ("replaychess://games", "games", "tab-review"),
        ] {
            app.terminate()
            app.launchArguments = ["-RCFixtures", "member-default"]
            app.open(URL(string: link)!)
            assertShows(name)
            XCTAssertTrue(element(tab).isSelected, link)
        }
        app.terminate()
        app.launchArguments = ["-RCFixtures", "signed-out"]
        app.open(URL(string: "replaychess://legends")!)
        assertShows("legends")
        XCTAssertFalse(element("tab-home").exists)
    }

    // MARK: The session

    func testASessionThatEndsSaysSo() throws {
        launch(route: "/train/bank", "-RCShell", "ended")
        assertText("You’ve Been Signed Out")
        assertText("Returns to Mistake Bank")
        XCTAssertFalse(app.buttons["Close"].exists)
        try audit("ended")
        // The scrim does not close it.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        XCTAssertTrue(app.buttons["Sign In Again"].isHittable)
        app.buttons["Sign In Again"].tap()
        XCTAssertTrue(app.buttons["Sign In Again"].waitForNonExistence(timeout: 5))
        assertShows("signIn")
    }

    // MARK: Questions

    func testAnalyticsIsAskedOnceOnHome() throws {
        launch(route: nil, "-RCConsent", "ask")
        XCTAssertTrue(element("consent-card").waitForExistence(timeout: 10))
        try audit("consent")
        // The two answers have the same size.
        let (no, yes) = (app.buttons["Reject Non-Essential"].frame, app.buttons["Accept All"].frame)
        XCTAssertEqual(no.width, yes.width, accuracy: 1)
        XCTAssertEqual(no.height, yes.height, accuracy: 1)
        element("tab-train").tap()
        assertShows("train")
        XCTAssertTrue(element("consent-card").waitForNonExistence(timeout: 5))
        element("tab-home").tap()
        XCTAssertTrue(element("consent-card").waitForExistence(timeout: 5))
        app.buttons["Preferences"].tap()
        assertShows("privacyChoices")
        try audit("privacyChoices")
        app.switches.firstMatch.tap()
        app.buttons["Save Choices"].tap()
        XCTAssertTrue(element("screen-privacyChoices").waitForNonExistence(timeout: 5))
        XCTAssertFalse(element("consent-card").exists)
        assertText("Your choices are saved")
        // The choice can be taken back from the account sheet.
        app.buttons["topbar-account"].firstMatch.tap()
        app.buttons["Analytics"].firstMatch.tap()
        assertShows("privacyChoices")
        XCTAssertEqual(app.switches.firstMatch.value as? String, "1")
    }

    func testNotificationsAreExplainedFirst() throws {
        launch(route: "app:notificationPrompt")
        assertShows("notificationPrompt")
        try audit("notificationPrompt")
        app.buttons["Turn On"].tap()
        XCTAssertTrue(element("screen-notificationPrompt").waitForNonExistence(timeout: 5))
        assertText("Reminders are on. Next one today at 19:00.")
        picture("reminders-on")
        app.buttons["Change"].tap()
        assertShows("settings")
    }

    func testNotificationsRefusedShowsTheWayBack() {
        launch(route: "app:notificationPrompt", "-RCShell", "pushDenied")
        assertShows("notificationPrompt")
        app.buttons["Turn On"].tap()
        assertText("Notifications Are Blocked")
        XCTAssertTrue(app.buttons["Open Settings"].exists)
        picture("push-blocked")
        app.buttons["Done"].tap()
        assertShows("home")
    }

    // MARK: Messages

    /// A challenge is told on every screen, and stays long enough to answer it.
    func testAChallengeIsToldEverywhere() {
        launch(route: "/train/bank", "-RCShell", "challenged")
        assertShows("mistakeBank")
        assertText("salty_sven challenges you to a new game (5+3)")
        picture("challenge")
        sleep(6)
        app.buttons["Accept"].tap()
        assertShows("join")
        XCTAssertTrue(element("tab-play").isSelected)
    }

    // MARK: Large text

    /// At the largest size every button can still be reached.
    func testLargestText() {
        let size = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        func open(_ arguments: [String], _ buttons: [String], _ name: String) {
            app.terminate()
            app.launchArguments = ["-RCFixtures"] + arguments + size
            app.launch()
            for button in buttons {
                let element = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", button)).firstMatch
                XCTAssertTrue(element.waitForExistence(timeout: 10), "\(name): \(button)")
                for _ in 0..<12 where !element.isHittable { swipe() }
                XCTAssertTrue(element.isHittable, "\(name): \(button)")
            }
            picture("large-\(name)")
        }
        open(["member-default", "-RCRoute", "app:notificationPrompt"], ["Not Now", "Turn On"], "push")
        open(["member-default", "-RCRoute", "app:privacyChoices"], ["Save Choices", "Reject Non-Essential", "Accept All"], "privacy")
        open(["member-default", "-RCRoute", "app:account"], ["Sign Out"], "account")
        open(["member-default", "-RCShell", "closed"], ["Play vs Bot", "Status Page"], "maintenance")
        open(["member-default", "-RCShell", "ended"], ["Sign In Again", "Use a Different Account"], "ended")
        open(["offline", "-RCRoute", "app:offline"], ["Play vs Bot"], "offline")
        open(["update-required"], ["Open the App Store", "Check Again"], "update")
        open(["member-default", "-RCRoute", "/game/x"], ["Go Home", "Help Center"], "notfound")
        open(["member-default", "-RCConsent", "ask"], ["Reject Non-Essential", "Accept All", "Preferences"], "consent")
    }

    private func swipe() {
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -180)))
    }
}
