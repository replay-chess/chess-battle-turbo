import XCTest

/// The ways into a game against a real server, with a scripted opponent (scripts/play-live.sh starts both). Skipped otherwise.
@MainActor
final class PlayLiveUITests: XCTestCase {
    private var app: XCUIApplication!
    /// The code of the link that the opponent made, or the slug of the arena.
    private var given = ""

    override func setUp() async throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let ticket = environment["RC_SIGN_IN_TICKET"], environment["RC_PLAY_LIVE"] != nil else {
            throw XCTSkip("needs a server and an opponent: scripts/play-live.sh")
        }
        given = environment["RC_PLAY_LIVE"] ?? ""
        app = XCUIApplication()
        app.launchEnvironment["RC_SIGN_IN_TICKET"] = ticket
    }

    private func launch(_ route: String) {
        app.launchArguments = ["-RCServer", "local", "-RCRoute", route]
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func assertShows(_ id: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element(id).waitForExistence(timeout: timeout), "\(id) is not on screen", file: file, line: line)
        keep(id)
    }

    /// A picture for the result bundle.
    private func keep(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    /// The person comes back from another app.
    private func leaveAndReturn() {
        XCUIDevice.shared.press(.home)
        sleep(5)
        app.activate()
    }

    func testTheQueueFindsTheOpponent() {
        launch("/play?tab=online&tc=10%2B0&pos=start")
        assertShows("hub-play", timeout: 60)
        element("hub-play").tap()
        assertShows("queue-searching")
        assertShows("screen-game", timeout: 90)
    }

    func testAFriendOpensTheLink() {
        launch("/play?tab=friend&tc=3%2B0")
        assertShows("hub-play", timeout: 60)
        element("hub-play").tap()
        assertShows("challenge-waiting")
        element("copy-link").tap()
        leaveAndReturn()
        assertShows("challenge-waiting")
        // scripts/play-live.sh takes the link from the clipboard of the simulator and lets the opponent accept.
        assertShows("screen-game", timeout: 90)
    }

    func testTheInvitationIsAccepted() {
        launch("/join/\(given)")
        assertShows("challenge-accept", timeout: 60)
        element("challenge-accept").tap()
        assertShows("screen-game")
    }

    func testADeadLinkSaysSo() {
        launch("/join/\(given)")
        assertShows("challenge-unavailable", timeout: 60)
    }

    func testTheArenaFindsTheOpponent() {
        launch("/t/\(given)")
        assertShows("lobby", timeout: 60)
        leaveAndReturn()
        assertShows("lobby")
        // The start is up to three minutes away.
        assertShows("find-match", timeout: 240)
        element("find-match").tap()
        assertShows("screen-game", timeout: 120)
    }
}
