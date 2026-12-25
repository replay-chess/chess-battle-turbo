import XCTest

/// Home and training in fixture mode. With TEST_RUNNER_SHOTS=<folder> each stop is also written there as a picture,
/// with TEST_RUNNER_DARK=yes in dark mode and with TEST_RUNNER_TEXT=UICTContentSizeCategoryAccessibilityXXXL in that text size.
@MainActor
final class TrainUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        if environment["DARK"] == "yes" { XCUIDevice.shared.appearance = .dark }
    }

    override func tearDown() async throws { XCUIDevice.shared.appearance = .light }

    private var environment: [String: String] { ProcessInfo.processInfo.environment }

    private func launch(_ route: String, as viewer: String = "member-default") {
        app.launchArguments = ["-RCFixtures", viewer, "-RCRoute", route]
        if let size = environment["TEXT"] { app.launchArguments += ["-UIPreferredContentSizeCategoryName", size] }
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    @discardableResult
    private func see(_ id: String, _ timeout: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let found = element(id)
        XCTAssertTrue(found.waitForExistence(timeout: timeout), "\(id) is not on screen", file: file, line: line)
        return found
    }

    private func shoot(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
        // Fades and toasts come to rest.
        Thread.sleep(forTimeInterval: 0.6)
        let file = URL(filePath: folder).appending(path: "\(name).png")
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: file)
    }

    /// Hub, the plan's session, hint, solution, grade, the menu, the end, the summary.
    func testPlanToSummary() {
        launch("/train")
        see("hub-plan")
        shoot("hub")
        see("hub-start").tap()
        see("trainer-status")
        shoot("runner-1-start")
        see("trainer-hint").tap()
        shoot("runner-2-hint")
        element("trainer-hint").tap()
        shoot("runner-3-arrow")
        see("trainer-more").tap()
        XCTAssertTrue(app.buttons["Show Solution"].waitForExistence(timeout: 5))
        shoot("runner-4-menu")
        app.buttons["Show Solution"].tap()
        let again = see("grade-again")
        shoot("runner-5-shown")
        again.tap()
        see("trainer-hint")
        shoot("runner-6-next")
        see("trainer-more").tap()
        XCTAssertTrue(app.buttons["End Session"].waitForExistence(timeout: 5))
        app.buttons["End Session"].tap()
        see("summary-title")
        shoot("summary")
        app.swipeUp()
        shoot("summary-2")
        see("summary-back").tap()
        see("hub-plan")
    }

    func testBankFiltersAndRemoves() {
        launch("/train/bank")
        see("bank-row")
        shoot("bank")
        see("bank-filter").tap()
        let theme = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'filter-' AND identifier != 'filter-show'")).firstMatch
        XCTAssertTrue(theme.waitForExistence(timeout: 5))
        theme.tap()
        shoot("bank-filter")
        see("filter-show").tap()
        see("bank-row")
        shoot("bank-filtered")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More for'")).firstMatch.tap()
        XCTAssertTrue(app.buttons["Remove From Bank"].waitForExistence(timeout: 5))
        shoot("bank-menu")
        app.buttons["Remove From Bank"].tap()
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
        shoot("bank-removed")
        app.buttons["Undo"].tap()
        // Near its top: with very large text its middle is under the bar.
        element("bank-row").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.1)).tap()
        // A wide screen shows the position beside the list first.
        let solve = app.buttons["Solve This One"].firstMatch
        if UIDevice.current.userInterfaceIdiom == .pad, solve.waitForExistence(timeout: 5) { solve.tap() }
        see("trainer-status")
    }

    func testThemeStartsPuzzles() {
        launch("/train")
        see("hub-plan")
        app.swipeUp()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Puzzles by Theme'")).firstMatch.tap()
        let theme = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'theme-'")).firstMatch
        XCTAssertTrue(theme.waitForExistence(timeout: 10))
        shoot("themes")
        theme.tap()
        see("trainer-board")
        Thread.sleep(forTimeInterval: 1)
        shoot("puzzle")
    }

    func testWeaknessDrill() {
        launch("/train/weakness")
        see("weakness-headline")
        shoot("weakness")
        see("weakness-drill").tap()
        see("drill-start")
        shoot("drill")
        see("drill-start").tap()
        see("trainer-status")
        see("topbar-back").tap()
        see("weakness-headline")
        app.swipeUp()
        app.swipeUp()
        shoot("weakness-breakdown")
        for tab in ["Clock", "Openings", "Strengths"] {
            app.buttons[tab].firstMatch.tap()
            shoot("weakness-\(tab.lowercased())")
        }
    }

    func testStreakSheet() {
        launch("/train")
        see("hub-streak").tap()
        XCTAssertTrue(app.buttons["See All Milestones"].waitForExistence(timeout: 8))
        shoot("streak")
    }

    func testHomeScrolls() {
        launch("/home")
        see("home-greeting")
        app.swipeUp()
        shoot("home-2")
        app.swipeUp()
        shoot("home-3")
        see("home-bank")
    }

    func testNonMemberSeesTheMembershipCard() {
        for (route, name) in [("/home", "home"), ("/train", "train"), ("/train/bank", "bank"), ("/train/weakness", "weakness")] {
            launch(route, as: "non-member")
            see("member-gate")
            shoot("gate-\(name)")
        }
    }
}
