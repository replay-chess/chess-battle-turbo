import XCTest

/// Touch on the shared components, on the pages of the gallery (`-RCRoute /dev/gallery/…`).
@MainActor
final class GalleryUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func open(_ page: String, largestText: Bool = false) {
        app.launchArguments = ["-RCRoute", "/dev/gallery/\(page)"]
        if largestText { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    /// The middle of a square, White below.
    private func square(_ name: String) -> XCUICoordinate {
        let file = CGFloat(name.utf8.first! - 97), rank = CGFloat(Int(name.suffix(1))!)
        return element("board").coordinate(withNormalizedOffset: CGVector(dx: (file + 0.5) / 8, dy: (8.5 - rank) / 8))
    }

    private func assertEvent(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let shown = element("event")
        let found = expectation(for: NSPredicate(format: "label == %@", text), evaluatedWith: shown)
        XCTAssertEqual(XCTWaiter().wait(for: [found], timeout: 5), .completed, "shows \(shown.label)", file: file, line: line)
    }

    private func assertGone(_ thing: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(thing.waitForNonExistence(timeout: 5), file: file, line: line)
    }

    func testMovesByTapAndByDrag() {
        open("board")
        XCTAssertTrue(element("board").waitForExistence(timeout: 15))
        square("e2").tap()
        square("e4").tap()
        assertEvent("move e2e4")
        square("e7").press(forDuration: 0.05, thenDragTo: square("e5"))
        assertEvent("move e7e5")
        square("g1").press(forDuration: 0.05, thenDragTo: square("f3"))
        assertEvent("move g1f3")
        // No knight goes there: the piece returns and nothing is played.
        square("b8").press(forDuration: 0.05, thenDragTo: square("b5"))
        XCTAssertFalse(element("event").label.hasPrefix("move b8"))
        square("b8").press(forDuration: 0.05, thenDragTo: square("c6"))
        assertEvent("move b8c6")
    }

    func testPremove() {
        open("board")
        XCTAssertTrue(app.buttons["Premove"].waitForExistence(timeout: 15))
        app.buttons["Premove"].tap()
        square("d7").tap()
        square("d5").tap()
        assertEvent("premove d7d5")
    }

    func testPromotionAsksForThePiece() {
        open("board")
        XCTAssertTrue(app.buttons["Promotion"].waitForExistence(timeout: 15))
        app.buttons["Promotion"].tap()
        square("b7").tap()
        square("b8").tap()
        let queen = app.buttons["promote-queen"]
        XCTAssertTrue(queen.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(queen.frame.width, 44)
        app.buttons["promote-cancel"].tap()
        assertGone(queen)
        square("b7").press(forDuration: 0.05, thenDragTo: square("b8"))
        XCTAssertTrue(app.buttons["promote-knight"].waitForExistence(timeout: 5))
        app.buttons["promote-knight"].tap()
        assertEvent("move b7b8n")
    }

    /// The first arrow shows the focus on the king, then the arrows walk; Space picks up and puts down.
    /// Return does the same, but XCTest does not send a Return key that the app receives as one.
    ///
    /// iOS now and then shows "Keyboard Detected" for a moment when a test types, and that notice takes a key (seen in the
    /// log of the system). So the keys get three fresh starts; the log says how many were needed.
    func testKeyboardPlaysAMove() {
        for start in 1...3 {
            open("board")
            XCTAssertTrue(element("board").waitForExistence(timeout: 15))
            for key in [XCUIKeyboardKey.upArrow, .upArrow, .space, .upArrow, .upArrow, .space] { app.typeKey(key, modifierFlags: []) }
            let played = expectation(for: NSPredicate(format: "label == %@", "move e2e4"), evaluatedWith: element("event"))
            let isPlayed = XCTWaiter().wait(for: [played], timeout: 5) == .completed
            print("KEYBOARD: start \(start), \(element("event").label)")
            if isPlayed { break }
        }
        assertEvent("move e2e4")
        app.buttons["Promotion"].tap()
        square("b7").tap()
        square("b8").tap()
        XCTAssertTrue(app.buttons["promote-queen"].waitForExistence(timeout: 5))
        app.typeKey("r", modifierFlags: [])
        assertEvent("move b7b8r")
    }

    func testVoiceOverHasEverySquare() {
        open("board")
        XCTAssertTrue(element("square-e2").waitForExistence(timeout: 15))
        for id in ["square-a1", "square-h8", "square-e2", "square-d5"] { XCTAssertTrue(element(id).exists, id) }
        XCTAssertTrue(element("square-e2").label.localizedCaseInsensitiveContains("pawn"), element("square-e2").label)
        let side = element("board").frame.width / 8
        XCTAssertEqual(element("square-e4").frame.width, side, accuracy: 1)
        XCTAssertEqual(element("square-e4").frame.minX, element("board").frame.minX + side * 4, accuracy: 1)
    }

    func testSheetClosesInEveryWay() {
        open("overlays")
        let openIt = app.buttons["Sheet"]
        XCTAssertTrue(openIt.waitForExistence(timeout: 15))
        let close = app.buttons["Close"]
        openIt.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        assertGone(close)
        openIt.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        let head = close.coordinate(withNormalizedOffset: CGVector(dx: -3, dy: 0.5))
        head.press(forDuration: 0.05, thenDragTo: head.withOffset(CGVector(dx: 0, dy: 260)))
        assertGone(close)
        openIt.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.3)).tap()
        assertGone(close)
        XCTAssertTrue(openIt.isHittable)
    }

    func testDialogAndToast() {
        open("overlays")
        XCTAssertTrue(app.buttons["Dialog"].waitForExistence(timeout: 15))
        app.buttons["Dialog"].tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        assertGone(app.buttons["Cancel"])
        app.buttons["Undo Toast"].tap()
        XCTAssertTrue(app.buttons["Undo"].waitForExistence(timeout: 5))
        app.buttons["Undo"].tap()
        XCTAssertTrue(app.staticTexts["Last: undone"].waitForExistence(timeout: 5))
        assertGone(app.buttons["Undo"])
    }

    /// A challenge that stays a minute, and two short ones that came with it: all three are seen, the challenge comes back,
    /// its button works, and a swipe closes a toast, also one that starts on the button.
    func testToastsTakeTurns() {
        open("overlays")
        let start = app.buttons["Three Toasts"]
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        start.tap()
        let challenge = app.staticTexts["Vera challenges you to a new game (5+3)"]
        XCTAssertTrue(challenge.waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["Link copied."].waitForExistence(timeout: 9))
        XCTAssertFalse(challenge.exists)
        XCTAssertTrue(app.staticTexts["Your export is ready."].waitForExistence(timeout: 6))
        XCTAssertTrue(challenge.waitForExistence(timeout: 6))
        sleep(8)
        XCTAssertTrue(challenge.exists, "stays longer than others of its kind")
        app.buttons["Accept"].tap()
        XCTAssertTrue(app.staticTexts["Last: accepted"].waitForExistence(timeout: 5))
        assertGone(challenge)

        start.tap()
        XCTAssertTrue(challenge.waitForExistence(timeout: 5))
        let button = middle(of: app.buttons["Accept"])
        button.press(forDuration: 0.05, thenDragTo: button.withOffset(CGVector(dx: 0, dy: 120)))
        XCTAssertTrue(app.staticTexts["Link copied."].waitForExistence(timeout: 2), "the next one follows at once")
        XCTAssertFalse(challenge.exists)
        middle(of: app.staticTexts["Link copied."]).press(forDuration: 0.05, thenDragTo: middle(of: app.staticTexts["Link copied."]).withOffset(CGVector(dx: 260, dy: 0)))
        XCTAssertTrue(app.staticTexts["Your export is ready."].waitForExistence(timeout: 2))
    }

    /// At the largest text size the board stays usable, and what is under it stays on the screen.
    func testLargestTextLeavesTheBoard() {
        for (page, buttons) in [
            ("game/away", ["Back", "Offer Draw"]), ("game/offer", ["Decline", "Accept", "Back", "Offer Draw"]),
            ("game/viewing", ["Back to Live", "Back"]), ("result", ["See What the Coach Thinks", "Rematch", "New Game", "Share"]),
        ] {
            open(page, largestText: true)
            let board = element("board")
            XCTAssertTrue(board.waitForExistence(timeout: 15), page)
            let screen = app.windows.firstMatch.frame
            XCTAssertGreaterThanOrEqual(board.frame.width, 220, page)
            XCTAssertGreaterThanOrEqual(board.frame.height, 220, page)
            for title in buttons {
                let frame = app.buttons[title].firstMatch.frame
                XCTAssertTrue(screen.insetBy(dx: -0.5, dy: -0.5).contains(frame), "\(page): \(title) \(frame)")
                XCTAssertGreaterThanOrEqual(frame.height, 43.9, "\(page): \(title)")
                XCTAssertGreaterThanOrEqual(frame.minY, board.frame.maxY, "\(page): \(title)")
            }
        }
    }

    /// "More Below" has its own place under the part that scrolls. It goes when the end is in view, and nothing jumps.
    func testMoreBelowCoversNothing() {
        for largest in [false, true] {
            open("result/long", largestText: largest)
            let hint = app.buttons["More Below"]
            XCTAssertTrue(hint.waitForExistence(timeout: 15))
            let words = app.scrollViews.containing(.staticText, identifier: "You won by checkmate").firstMatch
            let before = words.frame
            XCTAssertLessThanOrEqual(before.maxY, hint.frame.minY + 0.5)
            XCTAssertGreaterThan(before.height, 60)
            // Slots at the largest size can be longer than one step of a finger.
            hint.tap()
            assertGone(hint)
            XCTAssertEqual(words.frame, before)
            XCTAssertTrue(app.staticTexts["Two positions went to your mistake bank."].isHittable)
            words.swipeDown()
            XCTAssertTrue(hint.waitForExistence(timeout: 5))
        }
    }

    /// Things that take a drag along the line must let a page scroll under them.
    func testGraphsAndSlidersLetThePageScroll() {
        // These two sections are shorter than an iPad, so there is nothing to scroll there.
        let scrolls = UIDevice.current.userInterfaceIdiom != .pad
        open("data/evaluation")
        let graph = labelled("Evaluation graph")
        XCTAssertTrue(graph.waitForExistence(timeout: 15))
        if scrolls { assertScrolls(from: graph, by: 200) }
        let ply = graph.value as? String
        middle(of: graph).press(forDuration: 0.05, thenDragTo: middle(of: graph).withOffset(CGVector(dx: 90, dy: 0)))
        XCTAssertNotEqual(graph.value as? String, ply)

        open("choices/sliders")
        let slider = labelled("Strength")
        XCTAssertTrue(slider.waitForExistence(timeout: 15))
        let value = slider.value as? String
        // More than one of its four steps, however wide the slider is.
        middle(of: slider).press(forDuration: 0.05, thenDragTo: slider.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertNotEqual(slider.value as? String, value)
        if scrolls { assertScrolls(from: slider, by: 200) }
    }

    private func labelled(_ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func middle(of thing: XCUIElement) -> XCUICoordinate { thing.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }

    private func assertScrolls(from thing: XCUIElement, by distance: CGFloat, file: StaticString = #filePath, line: UInt = #line) {
        let before = thing.frame.minY
        let value = thing.value as? String
        let start = middle(of: thing)
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: distance)))
        sleep(1)
        XCTAssertGreaterThan(abs(thing.frame.minY - before), 50, file: file, line: line)
        XCTAssertEqual(thing.value as? String, value, file: file, line: line)
    }

    func testBoardSpeed() {
        open("speed")
        let result = element("speed")
        XCTAssertTrue(result.waitForExistence(timeout: 15))
        let done = expectation(for: NSPredicate(format: "label CONTAINS 'frames'"), evaluatedWith: result)
        XCTAssertEqual(XCTWaiter().wait(for: [done], timeout: 90), .completed, result.label)
        print("BOARD SPEED: \(result.label)")
        let text = XCTAttachment(string: result.label)
        text.lifetime = .keepAlways
        add(text)
    }
}
