import XCTest

/// The shell against a real server, with an E2E member (`scripts/live-shell.sh A`). Skipped without a sign-in ticket.
@MainActor
final class LiveShellUITests: XCTestCase {
    private var app: XCUIApplication!
    private let environment = ProcessInfo.processInfo.environment
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        try XCTSkipIf((environment["RC_SIGN_IN_TICKET"] ?? "").isEmpty, "scripts/live-shell.sh starts this")
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func assertShows(_ name: String, _ time: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element("screen-\(name)").waitForExistence(timeout: time), "\(name) is not on screen", file: file, line: line)
    }

    private func start(signsIn: Bool) {
        app.launchArguments = ["-RCServer", environment["RC_SERVER"] ?? "local", "-RCConsent", "ask"]
        app.launchEnvironment = signsIn ? ["RC_SIGN_IN_TICKET": environment["RC_SIGN_IN_TICKET"]!] : [:]
        app.launch()
    }

    private func note(_ text: String) { print("LIVE \(text)") }

    private func picture(_ name: String) {
        guard let folder = environment["RC_SHOTS"] else { return }
        sleep(1)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }

    /// Sign-in, links, the background, the end of the app and the way back, notifications, the end of the session.
    func testOneDay() throws {
        start(signsIn: true)
        assertShows("home", 60)
        note("signed in, Home is there")
        if element("consent-card").waitForExistence(timeout: 5) {
            app.buttons["Reject Non-Essential"].tap()
            XCTAssertTrue(element("consent-card").waitForNonExistence(timeout: 5))
            note("analytics refused")
        }
        picture("live-home")

        XCUIDevice.shared.system.open(URL(string: "replaychess://train/bank")!)
        assertShows("mistakeBank")
        note("a link opened the Mistake Bank")

        // Longer away than the socket stays open for nothing (10 s).
        XCUIDevice.shared.press(.home)
        sleep(15)
        app.activate()
        assertShows("mistakeBank")
        note("back after 15 s in the background, same screen")

        // The system ends the app in the background: the next start continues there.
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.terminate()
        start(signsIn: false)
        assertShows("mistakeBank")
        XCTAssertTrue(element("tab-train").isSelected)
        note("after the end of the app: the session and the place are back")
        app.buttons["tab-train"].firstMatch.tap()
        XCUIDevice.shared.system.open(URL(string: "replaychess://train/bank")!)
        assertShows("mistakeBank")
        closeByHand()
        start(signsIn: false)
        assertShows("home")
        note("after the person closed the app: Home")

        try notifications()
        try endOfTheSession()
    }

    /// The app switcher, and the card of the app away to the top.
    private func closeByHand() {
        let bottom = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.998))
        let middle = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        bottom.press(forDuration: 0.1, thenDragTo: middle, withVelocity: .slow, thenHoldForDuration: 1)
        let card = springboard.otherElements.matching(NSPredicate(format: "identifier BEGINSWITH 'card:tech.playchess.app'")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "no card in the app switcher")
        picture("live-switcher")
        card.swipeUp(velocity: .fast)
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
    }

    private func notifications() throws {
        XCUIDevice.shared.system.open(URL(string: "replaychess://settings/notifications")!)
        assertShows("settings")
        element("tab-home").tap()
        app.terminate()
        app.launchArguments = ["-RCServer", environment["RC_SERVER"] ?? "local", "-RCRoute", "app:notificationPrompt"]
        app.launch()
        assertShows("notificationPrompt")
        picture("live-push")
        app.buttons["Turn On"].tap()
        let allow = springboard.buttons["Allow"]
        if allow.waitForExistence(timeout: 10) { allow.tap() }
        XCTAssertTrue(element("screen-notificationPrompt").waitForNonExistence(timeout: 30))
        picture("live-push-on")
        let toast = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'eminders are on' OR label CONTAINS 'Push is on'")).firstMatch
        note("notifications: \(toast.exists ? toast.label : "no toast any more")")
        // scripts/live-shell.sh sends two notifications: one now, one while the app is not running.
        note("READY FOR PUSH")
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Your review is ready'")).firstMatch
        guard banner.waitForExistence(timeout: 40) else { return note("no notification came") }
        picture("live-banner")
        banner.tap()
        assertShows("review")
        note("a tapped notification opened the review")
    }

    private func endOfTheSession() throws {
        note("READY FOR THE END")
        // The server ends the session; the app hears of it with its next request.
        let sheet = app.staticTexts["You’ve Been Signed Out"]
        for _ in 0..<12 where !sheet.exists {
            XCUIDevice.shared.press(.home)
            sleep(8)
            app.activate()
            _ = sheet.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(sheet.exists)
        picture("live-ended")
        app.buttons["Sign In Again"].tap()
        assertShows("signIn")
        note("the server ended the session: the sheet said so")
    }
}
