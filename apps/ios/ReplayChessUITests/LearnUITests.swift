import XCTest

/// The main flows of the Learn tab in fixture mode.
@MainActor
final class LearnUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, as viewer: String = "member") {
        app.launchArguments = ["-RCFixtures", viewer, "-RCRoute", route]
        app.launch()
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func assertShows(_ identifier: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element(identifier).waitForExistence(timeout: 15), "\(identifier) is not on screen", file: file, line: line)
    }

    /// Scrolls until it can be tapped.
    private func tap(_ identifier: String, file: StaticString = #filePath, line: UInt = #line) {
        assertShows(identifier, file: file, line: line)
        for _ in 0..<8 where !element(identifier).isHittable { app.swipeUp() }
        element(identifier).tap()
    }

    /// Legends, a legend, a lesson to its end and the last page.
    func testLessonFromTheLegendToItsEnd() {
        launch("/legends")
        tap("legend-paul-morphy")
        assertShows("screen-legend")
        tap("lesson-morphy-opera-game")
        assertShows("screen-lesson")
        // The lesson goes on at the second challenge; the coach shows both moves that are left.
        tap("lesson-show")
        for _ in 0..<20 where !element("lesson-finish").exists {
            if element("lesson-show").exists { element("lesson-show").tap() } else if element("lesson-next").isEnabled {
                element("lesson-next").tap()
            }
        }
        tap("lesson-finish")
        assertShows("screen-lessonComplete")
        XCTAssertTrue(element("lesson-sentence").waitForExistence(timeout: 10))
    }

    func testOpeningSearchPageAndDrill() {
        launch("/openings")
        tap("family-c")
        XCTAssertTrue(element("family-c").isSelected)
        tap("opening-italian-game")
        assertShows("screen-opening")
        element("opening-next").tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Move 1 of'")).firstMatch.waitForExistence(timeout: 5))
        tap("opening-drill")
        assertShows("drill-count")
        for _ in 0..<40 where !element("drill-complete").exists {
            if element("drill-show").isEnabled { element("drill-show").tap() }
            usleep(400_000)
        }
        assertShows("drill-complete")
    }

    /// Everything public is there without an account; what needs one asks for it.
    func testGuestReadsAndIsAskedToSignIn() {
        launch("/legends", as: "signedout")
        tap("legend-mikhail-tal")
        assertShows("screen-legend")
        tap("legend-play")
        assertShows("screen-signIn")
    }

    func testSearchFindsAPage() {
        launch("/legends")
        tap("learn-search")
        let field = app.textFields["search-field"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("morphy")
        tap("hit-legend:paul-morphy")
        assertShows("screen-legend")
    }
}
