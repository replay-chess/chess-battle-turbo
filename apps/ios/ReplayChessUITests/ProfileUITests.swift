import XCTest

/// The main flows of the profile and the settings in fixture mode.
@MainActor
final class ProfileUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, as scenario: String = "member-default") {
        app.launchArguments = ["-RCFixtures", scenario, "-RCRoute", route]
        app.launch()
    }

    private func assertShows(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        let screen = app.descendants(matching: .any).matching(identifier: "screen-\(name)").firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 10), "\(name) is not on screen", file: file, line: line)
    }

    private func tap(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "no button \(label)", file: file, line: line)
        for _ in 0..<6 where !button.isHittable { app.swipeUp() }
        button.tap()
    }

    private func keep(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func assertText(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let found = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "\(text) is not on screen", file: file, line: line)
    }

    func testProfileTabsAndAGame() {
        launch("/profile")
        assertShows("profile")
        for tab in ["games", "stats", "milestones", "overview"] {
            let button = app.buttons["profile-tab-\(tab)"].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 10))
            button.tap()
            XCTAssertTrue(button.isSelected, tab)
        }
        app.buttons["profile-tab-games"].firstMatch.tap()
        let game = app.buttons["profile-game"].firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 10))
        game.tap()
        assertShows("review")
    }

    func testEditingAsksBeforeItLosesText() {
        launch("/profile/edit")
        assertShows("profileEdit")
        let name = app.textFields["edit-name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap()
        name.typeText("x")
        assertText("Fix the highlighted fields to save.")
        app.buttons["topbar-back"].firstMatch.tap()
        tap("Keep Editing")
        XCTAssertTrue(name.exists)
        app.buttons["topbar-back"].firstMatch.tap()
        tap("Leave")
        XCTAssertTrue(name.waitForNonExistence(timeout: 10))
    }

    /// The simulator's own library has photos.
    func testChoosingAPhoto() throws {
        launch("/profile/edit")
        tap("Choose Photo")
        let photo = app.images.matching(NSPredicate(format: "identifier CONTAINS 'PXG' OR label BEGINSWITH 'Photo'")).firstMatch
        try XCTSkipUnless(photo.waitForExistence(timeout: 20), "this simulator shows no photos")
        photo.tap()
        assertText("Drag and pinch")
        keep("crop")
        tap("Use Photo")
        assertText("You have unsaved changes.")
        keep("crop-used")
        tap("Save Changes")
        assertText("Profile saved")
    }

    func testReportThenBlockThenUndo() {
        launch("/@tal_fan_77")
        assertShows("player")
        tap("More")
        tap("Report tal_fan_77")
        assertShows("report")
        tap("Send Report")
        assertText("We review every report.")
        tap("Done")
        tap("More")
        tap("Block tal_fan_77")
        tap("Block")
        assertText("You blocked tal_fan_77")
        tap("Unblock")
        XCTAssertTrue(app.buttons["Challenge"].firstMatch.waitForExistence(timeout: 10))
    }

    func testAccountDeletionNeedsTheExactName() {
        launch("/settings/account")
        assertShows("settings")
        tap("Delete Account")
        let field = app.textFields["delete-confirm"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let delete = app.buttons["delete-final"].firstMatch
        XCTAssertFalse(delete.isEnabled)
        field.tap()
        field.typeText("knightowl_88")
        XCTAssertTrue(delete.isEnabled)
    }

    /// The question comes above the sheet that needs it, once, and the sheet goes on afterwards.
    func testChangingTheEmailAsksOnceWhoItIs() {
        launch("/settings/account")
        tap("Change, Email")
        let address = app.textFields["name@example.com"].firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10))
        address.tap()
        address.typeText("new@example.com")
        tap("Send Code")
        assertText("Confirm It's You")
        keep("step-up")
        app.typeText("424242")
        assertText("We sent a 6-digit code to new@example.com")
        keep("email-code")
        app.typeText("424242")
        assertText("Email changed to n")
        XCTAssertTrue(app.staticTexts["Confirm It's You"].waitForNonExistence(timeout: 5))
        // Nothing invisible lies above the page.
        tap("Change Password, Password")
        assertText("Repeat the new password")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Change, Username"].firstMatch.waitForExistence(timeout: 10))
    }

    func testALinkOfAnAnswerOpensAnotherAnswer() {
        launch("/help#fair-use")
        assertText("30 questions a day")
        keep("help-part")
    }

    func testSupportIsReachableWithoutAnAccount() {
        for (route, text) in [("/help", "Help"), ("/contact", "Contact"), ("/privacy", "Privacy"), ("/licenses", "In This App")] {
            launch(route, as: "signed-out")
            assertText(text)
            XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'hello@playchess.tech'")).firstMatch.waitForExistence(timeout: 10), route)
        }
    }
}
