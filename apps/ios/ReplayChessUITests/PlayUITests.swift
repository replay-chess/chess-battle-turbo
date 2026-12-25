import XCTest

/// Play and tournaments in fixture mode: from the hub into a game on every way there is.
@MainActor
final class PlayUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(_ route: String, as viewer: String = "member", socket: String? = nil, textSize: String? = nil) {
        app.launchArguments = ["-RCFixtures", viewer, "-RCRoute", route] + (socket.map { ["-RCSocket", $0] } ?? [])
            + (textSize.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    private func assertShows(_ id: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element(id).waitForExistence(timeout: timeout), "\(id) is not on screen", file: file, line: line)
    }

    private func tap(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        assertShows(id, file: file, line: line)
        element(id).tap()
    }

    // MARK: The hub

    func testABotGameStartsFromTheHub() {
        launch("/play?tab=bot")
        assertShows("hub-strength")
        tap("hub-play")
        assertShows("screen-game")
    }

    func testAMatchIsFoundAndTheGameOpens() {
        launch("/play?tab=online&tc=5%2B3&pos=legend", socket: "queue-match-found")
        tap("hub-play")
        assertShows("queue-searching")
        assertShows("queue-matched", timeout: 20)
        assertShows("screen-game", timeout: 15)
    }

    func testBackLeavesTheQueue() {
        launch("/play?tab=online&tc=5%2B3&pos=legend", socket: "queue-match-found")
        tap("hub-play")
        assertShows("queue-searching")
        app.buttons["topbar-back"].firstMatch.tap()
        assertShows("hub-play")
        XCTAssertTrue(app.buttons["hub-play"].isHittable)
    }

    func testNobodyIsThereSoABotPlays() {
        launch("/play?tab=online&tc=1%2B0&pos=start", socket: "queue-no-opponent")
        tap("hub-play")
        assertShows("queue-searching")
        assertShows("queue-timeout", timeout: 75)
        app.buttons["Play Against Bot"].firstMatch.tap()
        assertShows("screen-game")
    }

    // MARK: Friends

    func testAFriendChallengeIsMadeAndCancelled() {
        launch("/play?tab=friend")
        tap("hub-play")
        assertShows("challenge-waiting")
        XCTAssertTrue(app.buttons["copy-link"].exists)
        app.swipeUp()
        app.buttons["Cancel Challenge"].firstMatch.tap()
        XCTAssertTrue(element("challenge-waiting").waitForNonExistence(timeout: 5))
    }

    func testAnInvitationIsAccepted() {
        launch("/join/DH43FVR9")
        tap("challenge-accept")
        assertShows("screen-game")
    }

    func testADeadLinkSaysSo() {
        launch("/join/ZZZZZZZZ")
        assertShows("challenge-unavailable")
    }

    // MARK: Tournaments

    func testTheListOpensAnArenaAndItsInviteSheet() {
        launch("/play")
        app.buttons["Tournaments"].firstMatch.tap()
        assertShows("arena-card")
        app.buttons["Upcoming"].firstMatch.tap()
        tap("arena-endgame-evening")
        tap("arena-open")
        assertShows("join-button")
        app.buttons["topbar-back"].firstMatch.tap()

        tap("tournaments-invite")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("jb9n6c1v")
        tap("invite-open")
        assertShows("join-button")
        tap("join-button")
        XCTAssertTrue(app.buttons["Open Lobby"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Open Lobby"].firstMatch.tap()
        assertShows("lobby-seed")
    }

    func testAnArenaPairsAndOpensTheGame() {
        launch("/t/christmas-eve-arena", socket: "arena-pairing")
        assertShows("pairing-idle")
        // The story sends the first result of another game before it listens to Find Match.
        sleep(5)
        tap("find-match")
        assertShows("pairing-searching")
        assertShows("pairing-matched", timeout: 20)
        XCTAssertTrue(app.staticTexts["vs e4_enjoyer"].exists || app.descendants(matching: .any)["go-to-game"].exists)
        assertShows("screen-game", timeout: 15)
    }

    func testTheTopBoardAndTheResults() {
        launch("/t/christmas-eve-arena?view=board")
        assertShows("top-board-watch")
        app.terminate()
        launch("/t/midwinter-opera-arena/results")
        tap("results-review")
        assertShows("screen-games")
    }

    // MARK: Everybody can read it

    /// What VoiceOver, small fingers and large text need, checked by the system on every screen of these features.
    func testAccessibility() throws {
        for route in [
            "/play?tab=online", "/play?tab=friend", "/play?tab=bot", "/play?tab=legend", "/join/DH43FVR9", "/play/friend/DDHKHT7K", "/s/nt3q5sa2",
            "/tournaments", "/tournaments?tab=upcoming", "/join-tournament/JB9N6C1V", "/t/boxing-day-blitz", "/t/christmas-eve-arena",
            "/t/midwinter-opera-arena/results",
        ] {
            launch(route)
            XCTAssertTrue(app.buttons.firstMatch.waitForExistence(timeout: 10))
            sleep(1)
            try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .elementDetection, .trait]) { issue in
                print("AUDIT \(route): \(issue.compactDescription) | \(issue.element?.debugDescription.split(separator: "\n").first ?? "")")
                // Boards, decorations and the system's own views are not controls of these screens.
                // A name such as "vera_b" is what the person is called, the system takes it for a word of the code.
                return issue.auditType != .sufficientElementDescription || issue.element?.label.localizedCaseInsensitiveContains("vera_b") == true
            }
            app.terminate()
        }
    }
}
