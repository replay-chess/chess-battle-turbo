import XCTest

/// The shell's main flows in fixture mode.
@MainActor
final class ShellUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String? = nil, as viewer: String = "member") {
        app.launchArguments = ["-RCFixtures", viewer] + (route.map { ["-RCRoute", $0] } ?? [])
        app.launch()
    }

    private func screen(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "screen-\(name)").firstMatch
    }

    private func tab(_ name: String) -> XCUIElement { app.buttons["tab-\(name)"].firstMatch }

    private func assertShows(_ name: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(screen(name).waitForExistence(timeout: 10), "\(name) is not on screen", file: file, line: line)
    }

    func testTabsKeepTheirState() {
        launch("/train/bank")
        assertShows("mistakeBank")
        XCTAssertTrue(tab("train").isSelected)
        tab("home").tap()
        assertShows("home")
        XCTAssertFalse(screen("mistakeBank").isHittable)
        tab("train").tap()
        assertShows("mistakeBank")
        tab("train").tap()
        assertShows("train")
        XCTAssertFalse(screen("mistakeBank").exists)
    }

    func testBarsHaveTheirPlaces() {
        launch()
        assertShows("home")
        let window = app.windows.firstMatch.frame
        let brand = app.buttons["topbar-brand"].firstMatch.frame
        let account = app.buttons["topbar-account"].firstMatch.frame
        XCTAssertEqual(brand.minX, 16, accuracy: 1)
        XCTAssertGreaterThan(account.minX, brand.maxX)
        XCTAssertEqual(account.midX, window.maxX - 32, accuracy: 1)
        var x: CGFloat = 0
        for name in ["home", "play", "train", "learn", "review"] {
            let frame = tab(name).frame
            XCTAssertEqual(frame.height, 56, accuracy: 1, name)
            XCTAssertGreaterThanOrEqual(frame.width, 44, name)
            XCTAssertGreaterThanOrEqual(frame.minX, x - 1, name)
            x = frame.maxX
        }
    }

    func testLinksOpenTheirScreen() {
        launch()
        assertShows("home")
        XCUIDevice.shared.system.open(URL(string: "replaychess://train/bank")!)
        assertShows("mistakeBank")
        XCUIDevice.shared.system.open(URL(string: "tech.playchess.app://openings/italian-game")!)
        assertShows("opening")
        XCTAssertTrue(tab("learn").isSelected)
    }

    func testBackButtonAndEdgeSwipe() {
        launch("/train/bank")
        assertShows("mistakeBank")
        app.buttons["topbar-back"].firstMatch.tap()
        assertShows("train")

        app.terminate()
        launch("/train/bank")
        assertShows("mistakeBank")
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: app.frame.width * 0.8, dy: 0)))
        XCTAssertTrue(screen("mistakeBank").waitForNonExistence(timeout: 5))
        assertShows("train")
    }

    /// A swipe that starts in the middle belongs to the screen: it drags pieces and lists.
    func testSwipeFromTheMiddleDoesNotGoBack() {
        launch("/train/bank")
        assertShows("mistakeBank")
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5))
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: app.frame.width * 0.5, dy: 0)))
        XCTAssertFalse(screen("mistakeBank").waitForNonExistence(timeout: 1.5))
    }

    func testAGameHidesTheTabBarAndIsNotLeftByASwipe() {
        launch("/game/cmh2k3l4m0001abcd1234efgh")
        assertShows("game")
        XCTAssertFalse(tab("home").isHittable)
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: app.frame.width * 0.8, dy: 0)))
        XCTAssertFalse(screen("game").waitForNonExistence(timeout: 1.5))
    }

    func testAccountSheetOpensAndCloses() {
        launch()
        assertShows("home")
        let account = app.buttons["topbar-account"].firstMatch
        account.tap()
        assertShows("account")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(screen("account").waitForNonExistence(timeout: 5))
        // By the grabber, all the way down.
        account.tap()
        assertShows("account")
        let head = app.buttons["Close"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: -3, dy: 0.5))
        head.press(forDuration: 0.05, thenDragTo: head.withOffset(CGVector(dx: 0, dy: 320)))
        XCTAssertTrue(screen("account").waitForNonExistence(timeout: 5))
        XCTAssertTrue(tab("home").isHittable)
    }

    /// Every row leads somewhere, and the sheet is gone then.
    func testAccountSheetLeadsIntoTheApp() {
        launch()
        assertShows("home")
        for (row, name) in [
            ("account-profile", "profile"), ("Settings", "settings"), ("Membership", "membership"), ("Connected Accounts", "settings"),
            ("Help", "help"), ("Privacy", "legal"), ("Terms", "legal"),
        ] {
            app.buttons["topbar-account"].firstMatch.tap()
            assertShows("account")
            app.buttons[row].firstMatch.tap()
            XCTAssertTrue(screen("account").waitForNonExistence(timeout: 5), row)
            assertShows(name)
            app.buttons["topbar-back"].firstMatch.tap()
            XCTAssertTrue(screen(name).waitForNonExistence(timeout: 5), row)
        }
        app.buttons["topbar-account"].firstMatch.tap()
        app.buttons["Sign Out"].firstMatch.tap()
        assertShows("signIn")
        XCTAssertFalse(app.staticTexts["You’ve Been Signed Out"].exists)
    }

    /// The first key a test types can go to the "Keyboard Detected" notice of iOS (`GalleryUITests.testKeyboardPlaysAMove`).
    func testKeyboardGoesToTheTabs() {
        launch()
        assertShows("home")
        for _ in 1...3 {
            app.typeKey("3", modifierFlags: .command)
            if screen("train").waitForExistence(timeout: 5) { break }
        }
        assertShows("train")
        XCTAssertTrue(tab("train").isSelected)
        app.typeKey(",", modifierFlags: .command)
        assertShows("settings")
        app.typeKey("[", modifierFlags: .command)
        assertShows("train")
    }

    func testGuestsStartAtSignInAndLookAround() {
        launch(as: "signedout")
        assertShows("signIn")
        XCTAssertFalse(tab("home").exists)

        app.terminate()
        launch("/legends", as: "signedout")
        assertShows("legends")
        app.buttons["topbar-back"].firstMatch.tap()
        assertShows("signIn")
    }

    func testOnboardingHasNoTabs() {
        launch(as: "onboarding")
        assertShows("onboarding")
        XCTAssertFalse(tab("home").exists)
    }
}
