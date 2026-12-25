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
        let target = element(identifier)
        // A row far down does not exist before it is near.
        _ = target.waitForExistence(timeout: 5)
        for _ in 0..<8 where !(target.exists && target.isHittable) { app.swipeUp() }
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(identifier) is not on screen", file: file, line: line)
        target.tap()
    }

    /// Taps a move on a board with White below.
    private func play(_ from: String, _ to: String) {
        let board = element("board")
        for square in [from, to] {
            let file = CGFloat(square.unicodeScalars.first!.value) - 97
            let rank = CGFloat(Int(square.suffix(1))!)
            board.coordinate(withNormalizedOffset: CGVector(dx: (file + 0.5) / 8, dy: (8.5 - rank) / 8)).tap()
        }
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
        // The bar at the bottom lies over the button at first.
        app.swipeUp()
        tap("opening-drill")
        assertShows("drill-count")
        for (count, move) in [("e2", "e4"), ("g1", "f3"), ("f1", "c4"), ("c2", "c3"), ("d2", "d4")].enumerated() {
            let turn = NSPredicate(format: "label BEGINSWITH %@", "\(count) of 5")
            XCTAssertTrue(app.descendants(matching: .any).matching(turn).firstMatch.waitForExistence(timeout: 10), "move \(count + 1)")
            play(move.0, move.1)
        }
        assertShows("drill-complete")
    }

    /// Everything public is there without an account; what needs one asks for it.
    func testGuestReadsAndIsAskedToSignIn() {
        launch("/legends", as: "signedout")
        tap("legend-paul-morphy")
        assertShows("screen-legend")
        tap("legend-play")
        assertShows("screen-signIn")
    }

    func testSearchFindsAPage() {
        launch("/legends")
        tap("learn-search")
        assertShows("search-field")
        let field = element("search-field")
        field.tap()
        field.typeText("morphy")
        tap("hit-legend:paul-morphy")
        assertShows("screen-legend")
    }

    /// A page without a bar at the bottom once scrolled on until it was empty.
    func testPagesEndAtTheirEnd() {
        for (route, last) in [("/legends/paul-morphy", "position-opera-game"), ("/learn/legends", "guide-start")] {
            launch(route)
            XCTAssertTrue(element(last).waitForExistence(timeout: 15), route)
            for _ in 0..<4 { app.swipeUp(velocity: .fast) }
            XCTAssertTrue(element(last).isHittable, "\(route) scrolls past its end")
        }
    }

    /// Letters that are taken back before the answer comes leave the list as it was.
    func testOpeningsSearchTakenBack() {
        launch("/openings")
        assertShows("openings-count")
        let count = element("openings-count").label
        let field = app.searchFields.firstMatch
        field.tap()
        field.typeText("it" + XCUIKeyboardKey.delete.rawValue)
        let same = expectation(for: NSPredicate(format: "label == %@", count), evaluatedWith: element("openings-count"))
        wait(for: [same], timeout: 10)
        XCTAssertTrue(element("opening-italian-game").exists || app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'opening-'")).count > 0)
    }
}
