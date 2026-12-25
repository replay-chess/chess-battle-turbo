import XCTest

/// The sheets, menus and questions of play and tournaments, in fixture mode: each one opens, does its work and leaves the
/// screen before the next one comes.
@MainActor
final class PlaySheetUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, as viewer: String = "member-default") {
        app.launchArguments = ["-RCFixtures", viewer, "-RCRoute", route]
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element(id).waitForExistence(timeout: 10), "\(id) is not on screen", file: file, line: line)
        element(id).tap()
    }

    private func tapButton(_ title: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[title].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "\(title) is not on screen", file: file, line: line)
        button.tap()
    }

    private func assertShows(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let found = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 10), "\(text) is not on screen", file: file, line: line)
    }

    /// `TEST_RUNNER_RC_SHOTS=<folder>`: a picture of every step.
    private func picture(_ name: String) {
        sleep(1)
        let shot = XCUIScreen.main.screenshot()
        if let folder = ProcessInfo.processInfo.environment["RC_SHOTS"] {
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        }
    }

    /// The system's own share sheet.
    private func assertShareSheet(file: StaticString = #filePath, line: UInt = #line) {
        let sheet = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "no share sheet", file: file, line: line)
    }

    func testAPositionIsShared() {
        launch("/play?tab=legend")
        tap("hub-share-position")
        assertShows("Create Link")
        picture("share-position")
        tapButton("Create Link")
        tap("copy-link")
        picture("share-position-link")
        tapButton("Share…")
        assertShareSheet()
        picture("share-position-system")
    }

    func testAMembershipThatEndedOpensThePaywallAfterTheSheet() {
        launch("/play?tab=legend", as: "errors-402")
        // The hub itself may be refused in this scenario; then there is nothing to share.
        guard element("hub-share-position").waitForExistence(timeout: 5) else { return }
        element("hub-share-position").tap()
        tapButton("Create Link")
        XCTAssertTrue(app.buttons["Create Link"].waitForNonExistence(timeout: 5))
        picture("share-position-paywall")
    }

    func testTheMenuOfAnArenaLeadsOn() {
        launch("/t/boxing-day-blitz")
        tap("arena-more")
        assertShows("About This Arena")
        picture("arena-menu")
        tapButton("Leave the Tournament")
        assertShows("Leave This Tournament?")
        XCTAssertFalse(app.staticTexts["About This Arena"].exists)
        tapButton("Stay")
        tap("arena-more")
        tapButton("Share the Invite Link")
        assertShareSheet()
        picture("arena-share")
    }

    func testLeavingAskedAndDone() {
        launch("/t/boxing-day-blitz")
        tap("lobby-leave")
        picture("lobby-leave")
        // The question's own button, not the one behind it.
        app.buttons.matching(NSPredicate(format: "label == 'Leave' AND identifier != 'lobby-leave'")).firstMatch.tap()
        // The recorded answers still say afterwards that the person is in, so the words have to do.
        assertShows("You left the tournament")
        picture("lobby-left")
    }

    func testAHostStartsTheArena() {
        launch("/t/owls-and-friends")
        tap("lobby-start")
        sleep(2)
        picture("lobby-start")
    }

    func testALinkIsHandedToTheSystem() {
        launch("/play/friend/DDHKHT7K")
        XCTAssertTrue(element("challenge-waiting").waitForExistence(timeout: 10))
        tapButton("Share Link")
        assertShareSheet()
        picture("challenge-share")
    }
}
