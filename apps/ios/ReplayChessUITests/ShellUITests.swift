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
        app.open(URL(string: "replaychess://train/bank")!)
        assertShows("mistakeBank")
        app.open(URL(string: "tech.playchess.app://openings/italian-game")!)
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
        app.buttons["topbar-account"].firstMatch.tap()
        assertShows("account")
        // By the grabber, all the way down.
        screen("account").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertTrue(screen("account").waitForNonExistence(timeout: 5))
        XCTAssertTrue(tab("home").isHittable)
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
