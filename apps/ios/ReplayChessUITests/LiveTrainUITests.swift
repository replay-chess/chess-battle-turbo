import XCTest

/// Training against the real server with an E2E member. Skipped without a ticket:
///
///     T=$(rig ticket C) && TEST_RUNNER_RC_SIGN_IN_TICKET=$T scripts/test.sh --ui LiveTrainUITests
@MainActor
final class LiveTrainUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, ticket: String? = nil) {
        app.launchArguments = ["-RCServer", "local", "-RCRoute", route]
        app.launchEnvironment = ticket.map { ["RC_SIGN_IN_TICKET": $0] } ?? [:]
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    @discardableResult
    private func see(_ id: String, _ timeout: TimeInterval = 30, line: UInt = #line) -> XCUIElement {
        let found = element(id)
        XCTAssertTrue(found.waitForExistence(timeout: timeout), "\(id) is not on screen", line: line)
        return found
    }

    private func shoot(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
        Thread.sleep(forTimeInterval: 0.6)
        let file = URL(filePath: folder).appending(path: "\(name).png")
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    private func answerWithSolution(_ grade: String) {
        see("trainer-more").tap()
        XCTAssertTrue(app.buttons["Show Solution"].waitForExistence(timeout: 5))
        app.buttons["Show Solution"].tap()
        see("grade-\(grade)", 20).tap()
    }

    func testAnswersReachTheServer() throws {
        let ticket = ProcessInfo.processInfo.environment["RC_SIGN_IN_TICKET"] ?? ""
        try XCTSkipIf(ticket.isEmpty, "no ticket")
        launch("/home", ticket: ticket)
        see("home-greeting", 60)
        shoot("live-home")

        // The plan's session: one hint, one shown solution, away and back, the end, the summary the server wrote.
        app.buttons["Train"].firstMatch.tap()
        see("hub-plan")
        shoot("live-hub")
        see("hub-start").tap()
        see("trainer-hint").tap()
        see("trainer-note")
        shoot("live-runner")
        answerWithSolution("again")
        see("trainer-hint")
        let title = element("trainer-status").label
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 4)
        app.activate()
        see("trainer-hint")
        XCTAssertEqual(element("trainer-status").label, title)
        see("trainer-more").tap()
        XCTAssertTrue(app.buttons["End Session"].waitForExistence(timeout: 5))
        app.buttons["End Session"].tap()
        see("summary-title")
        let saving = app.staticTexts["Saving your results…"]
        XCTAssertTrue(saving.waitForNonExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Some results are still syncing."].exists)
        shoot("live-summary")
        see("summary-back").tap()
        see("hub-plan")

        // Puzzles of a theme.
        app.swipeUp()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Puzzles by Theme'")).firstMatch.tap()
        let theme = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'theme-' AND enabled == true")).firstMatch
        XCTAssertTrue(theme.waitForExistence(timeout: 20))
        shoot("live-themes")
        theme.tap()
        see("trainer-board")
        answerWithSolution("good")
        see("trainer-hint")
        shoot("live-puzzle")

        // The bank: remove one, the server is told when Undo is over.
        launch("/train/bank")
        see("bank-row")
        shoot("live-bank")
        if ProcessInfo.processInfo.environment["REMOVE"] == "yes" {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More for'")).firstMatch.tap()
            XCTAssertTrue(app.buttons["Remove From Bank"].waitForExistence(timeout: 5))
            app.buttons["Remove From Bank"].tap()
            XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["Undo"].waitForNonExistence(timeout: 20))
            Thread.sleep(forTimeInterval: 3)
            shoot("live-bank-removed")
        }

        // The profile, and a session that is not there.
        launch("/train/weakness")
        Thread.sleep(forTimeInterval: 4)
        shoot("live-weakness")
        launch("/train/session/cthissessionisnotthere00")
        XCTAssertTrue(app.staticTexts["This Session Is Gone"].waitForExistence(timeout: 30))
        shoot("live-gone")
    }
}
