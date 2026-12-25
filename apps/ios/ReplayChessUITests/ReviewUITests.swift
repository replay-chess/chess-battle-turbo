import XCTest

/// My Games, the review and the coach in fixture mode: what a member does after a game.
@MainActor
final class ReviewUITests: XCTestCase {
    private var app: XCUIApplication!
    private let loss = "/review/cmuiis3aktoq8d299j90i4r67"

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, as scenario: String = "member-default") {
        app.launchArguments = ["-RCFixtures", scenario, "-RCRoute", route]
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func labelled(_ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func containing(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func assertShows(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element("screen-\(name)").waitForExistence(timeout: 20), "\(name) is not on screen", file: file, line: line)
    }

    private func assertComes(_ thing: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(thing.waitForExistence(timeout: 20), "\(thing) did not come", file: file, line: line)
    }

    private func tap(_ button: String, file: StaticString = #filePath, line: UInt = #line) {
        let thing = app.buttons[button].firstMatch
        XCTAssertTrue(thing.waitForExistence(timeout: 20), "no button \(button)", file: file, line: line)
        thing.tap()
    }

    /// Closes the sheet and waits until it has left.
    private func close(file: StaticString = #filePath, line: UInt = #line) {
        let cross = app.buttons["Close"].firstMatch
        XCTAssertTrue(cross.waitForExistence(timeout: 20), "no button Close", file: file, line: line)
        // Without a title the element is as wide as the sheet; the cross stands at its end.
        cross.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.7)).tap()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: cross)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 20), .completed, "the sheet is still there", file: file, line: line)
    }

    /// The middle of a square, White below.
    private func square(_ name: String) -> XCUICoordinate {
        let file = CGFloat(name.utf8.first! - 97), rank = CGFloat(Int(name.suffix(1))!)
        return element("board").coordinate(withNormalizedOffset: CGVector(dx: (file + 0.5) / 8, dy: (8.5 - rank) / 8))
    }

    /// Kept in the result bundle, to look at.
    private func snap(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    func testFromTheArchiveThroughTheReview() {
        launch("/games")
        assertShows("games")
        let row = app.descendants(matching: .any).matching(identifier: "game-row").firstMatch
        assertComes(row)
        tap("Filter")
        assertComes(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show '")).firstMatch)
        snap("filters")
        tap("Losses")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show '")).firstMatch.tap()
        assertComes(app.buttons["Filter, 1 active"])
        snap("filtered")
        assertComes(labelled("Loss against tal_fan_77"))
        labelled("Loss against tal_fan_77").tap()

        assertShows("review")
        tap("More options")
        assertComes(app.buttons["Download PGN"])
        snap("review-menu")
        close()
        tap("Show All Moves")
        assertComes(app.buttons["Close"])
        snap("review-moves")
        close()

        tap("Start Review · 3 Moments")
        assertComes(containing("Moment 1 of 3"))
        // Not the best move, then the best one.
        square("a2").tap()
        square("a3").tap()
        assertComes(containing("Not quite"))
        snap("moment-wrong")
        square("d1").press(forDuration: 0.05, thenDragTo: square("c1"))
        assertComes(app.buttons["Show Line"])
        snap("moment-found")
        app.buttons["Next Moment"].firstMatch.tap()
        assertComes(containing("Moment 2 of 3"))
        tap("Reveal the Answer")
        assertComes(app.buttons["Show Line"])
        snap("moment-revealed")
        app.buttons["Next Moment"].firstMatch.tap()
        assertComes(containing("Moment 3 of 3"))
        tap("Reveal the Answer")
        tap("Finish Review")
        assertShows("reviewComplete")
        snap("complete")
        app.buttons["topbar-back"].firstMatch.tap()
        assertShows("games")
    }

    /// What is on screen when an answer does not come as it should.
    func testAnswersThatFail() {
        launch("\(loss)/coach?ply=36")
        assertShows("coach")
        for (name, question) in [("cut", "test cut"), ("error", "test error"), ("fallback", "test fallback"), ("last", "test last-answer")] {
            let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
            assertComes(field)
            field.tap()
            field.typeText(question)
            tap("Send Question")
            assertComes(labelled("You asked: \(question)"))
            XCTAssertTrue(app.buttons["Stop Answer"].waitForNonExistence(timeout: 20))
            snap("coach-\(name)")
        }
    }

    func testAskTheCoachAndReportTheAnswer() {
        launch("\(loss)/coach?ply=36")
        assertShows("coach")
        let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        assertComes(field)
        field.tap()
        field.typeText("test retraction")
        snap("coach-keyboard")
        tap("Send Question")
        assertComes(labelled("You asked: test retraction"))
        XCTAssertTrue(app.buttons["Stop Answer"].waitForNonExistence(timeout: 20))
        snap("coach-answer")
        let report = app.buttons.matching(NSPredicate(format: "label == 'Report This Answer'"))
        XCTAssertGreaterThan(report.count, 0)
        report.element(boundBy: report.count - 1).tap()
        assertComes(app.buttons["Send Report"])
        XCTAssertFalse(app.buttons["Send Report"].isEnabled)
        tap("Wrong move or evaluation")
        snap("coach-report")
        tap("Send Report")
        XCTAssertTrue(app.buttons["Send Report"].waitForNonExistence(timeout: 10))
        snap("coach-reported")
    }

    /// Nothing goes to the AI before the person allowed it, and "Not Now" leaves.
    func testTheCoachAsksForPermissionFirst() {
        launch("/games", as: "empty")
        assertShows("games")
        app.terminate()
        launch("/coach", as: "empty")
        assertComes(app.buttons["coach-allow"])
        XCTAssertTrue(containing("OpenRouter").exists)
        snap("consent")
        app.buttons["coach-not-now"].tap()
        XCTAssertTrue(app.buttons["coach-allow"].waitForNonExistence(timeout: 10))
        XCTAssertFalse(element("screen-coach").exists)
    }

    func testPracticeAgainstTheEngine() {
        launch("/practice?game=cmuiis3aktoq8d299j90i4r67&ply=36")
        assertShows("practice")
        assertComes(containing("Your move"))
        square("f1").press(forDuration: 0.05, thenDragTo: square("f5"))
        assertComes(app.buttons["19.Rxf5"])
        // The engine answers and it is the person's turn again.
        let back = expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: app.buttons["Take Back"])
        XCTAssertEqual(XCTWaiter().wait(for: [back], timeout: 30), .completed)
        snap("practice-played")
        tap("Hint")
        sleep(2)
        snap("practice-hint")
        tap("Take Back")
    }

    func testShareAReview() {
        launch("\(loss)/share")
        assertShows("reviewShare")
        tap("Create Link")
        assertComes(app.buttons["Copy Link"])
        snap("share-live")
        tap("Copy Link")
        assertComes(app.buttons["Link Copied"])
        app.swipeUp()
        tap("Stop Sharing This Link")
        snap("share-stop")
        tap("Stop Sharing")
        assertComes(app.buttons["Create a New Link"])
        snap("share-revoked")
    }

    func testASharedReviewNeedsNoAccount() {
        launch("/r/xyz2qr72", as: "signed-out")
        assertShows("sharedReview")
        assertComes(app.buttons["Create an Account"])
        tap("Previous Move")
        tap("Show the Key Moment")
        XCTAssertTrue(app.buttons["Show the Key Moment"].waitForNonExistence(timeout: 5))
    }
}
