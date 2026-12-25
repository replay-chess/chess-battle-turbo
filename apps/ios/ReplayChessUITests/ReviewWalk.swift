import XCTest

/// Temporary: walks through the feature and keeps a picture of every step. Not committed.
@MainActor
final class ReviewWalk: XCTestCase {
    private var app: XCUIApplication!
    private var n = 0
    private var prefix = ""
    private let out = "/private/tmp/claude-501/s/659206528730/scratchpad/ios-profile-review/walk"

    override func setUp() async throws {
        continueAfterFailure = true
        app = XCUIApplication()
        prefix = name.components(separatedBy: " ").last!.dropLast().replacingOccurrences(of: "test", with: "")
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
    }

    private func launch(_ route: String, as scenario: String = "member-default") {
        app.launchArguments = ["-RCFixtures", scenario, "-RCRoute", route]
        app.launch()
        _ = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'screen-'")).firstMatch.waitForExistence(timeout: 15)
        wait(1)
    }
    private func wait(_ s: Double) { Thread.sleep(forTimeInterval: s) }
    private func shot(_ label: String) {
        n += 1
        let file = "\(out)/\(prefix)-\(String(format: "%02d", n))-\(label).png"
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: file))
    }
    private func tap(_ label: String, _ line: UInt = #line) {
        let b = app.buttons[label].firstMatch
        guard b.waitForExistence(timeout: 6) else { XCTFail("no button \(label)", line: line); shot("missing-\(label)"); return }
        for _ in 0..<7 where !b.isHittable { app.swipeUp(velocity: 600) }
        b.tap()
        wait(0.7)
    }
    private func back() { app.buttons["topbar-back"].firstMatch.tap(); wait(0.7) }
    private func pull() {
        let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)), b = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
        a.press(forDuration: 0.05, thenDragTo: b)
        wait(1.5)
    }

    func testOwn() {
        launch("/profile")
        shot("overview")
        tap("Blitz"); shot("blitz")
        app.swipeUp(); shot("overview2")
        app.swipeUp(); shot("overview3")
        app.swipeDown(velocity: 3000); app.swipeDown(velocity: 3000); wait(1)
        pull(); shot("pulled-blitz")
        app.buttons["profile-tab-stats"].firstMatch.tap(); wait(1); shot("stats")
        pull(); shot("stats-pulled")
        app.swipeUp(); shot("stats2")
        app.buttons["profile-tab-milestones"].firstMatch.tap(); wait(1); shot("milestones")
        app.swipeDown(velocity: 3000); wait(0.5); pull(); shot("milestones-pulled")
        app.buttons["profile-tab-games"].firstMatch.tap(); wait(1); shot("games")
        tap("Wins"); shot("wins")
        tap("Draws"); shot("draws")
        app.buttons["profile-tab-overview"].firstMatch.tap(); wait(0.5)
        app.swipeDown(velocity: 3000); wait(0.5)
        tap("More"); shot("menu")
        tap("See It as Others Do"); wait(0.6); shot("as-others")
        back(); shot("back")
        tap("More"); tap("Share Profile Link"); wait(1.5); shot("share")
    }

    func testPlayer() {
        launch("/@tal_fan_77")
        shot("player")
        app.swipeUp(); shot("player2")
        app.swipeDown(velocity: 3000)
        tap("More"); tap("Block tal_fan_77"); shot("ask"); tap("Block"); shot("blocked")
        app.swipeUp(); shot("blocked2"); app.swipeDown(velocity: 3000)
        tap("Unblock"); shot("unblocked")
        tap("Challenge"); shot("challenge")
        launch("/@nobody_here", as: "errors-404"); shot("missing")
        launch("/@tal_fan_77", as: "signed-out"); shot("guest")
        app.swipeUp(); shot("guest2"); app.swipeDown(velocity: 3000)
        tap("More"); shot("guest-menu"); tap("Report tal_fan_77"); shot("guest-report")
        launch("/@tal_fan_77", as: "non-member"); shot("nonmember")
        launch("/@tal_fan_77", as: "lapsed"); shot("lapsed")
        launch("/@tal_fan_77", as: "errors-500"); shot("error")
        launch("/profile", as: "offline"); shot("offline")
        launch("/profile", as: "new-user"); shot("newuser")
        app.swipeUp(); shot("newuser2")
        launch("/profile", as: "heavy-user"); shot("heavy"); app.buttons["profile-tab-games"].firstMatch.tap(); wait(1); shot("heavy-games")
    }

    func testEdit() {
        launch("/profile/edit"); shot("edit")
        let field = app.textFields["edit-name"].firstMatch
        field.tap(); field.typeText("x_"); wait(0.8); shot("keyboard")
        app.swipeUp(); wait(0.5); shot("scrolled")
        let bio = app.textViews.firstMatch
        if bio.exists { bio.tap(); bio.typeText(" see www.me.com"); wait(0.8); shot("bio") }
        app.swipeDown(velocity: 3000); wait(0.5)
        // The edge swipe must ask too.
        let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5)), b = app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        a.press(forDuration: 0.05, thenDragTo: b); wait(1); shot("edge-swipe")
        if app.buttons["Keep Editing"].firstMatch.exists { tap("Keep Editing") } else { back(); shot("asked"); if app.buttons["Keep Editing"].firstMatch.exists { tap("Keep Editing") } }
        app.swipeUp(); wait(0.5); shot("bottom")
    }

    func testAccount() {
        launch("/settings/account"); shot("account")
        tap("Change Password, Password"); shot("password")
        let fields = app.secureTextFields
        fields.element(boundBy: 0).tap(); fields.element(boundBy: 0).typeText("correct horse")
        fields.element(boundBy: 1).tap(); fields.element(boundBy: 1).typeText("a longer one 77")
        fields.element(boundBy: 2).tap(); fields.element(boundBy: 2).typeText("a longer one 77\n"); wait(1.5); shot("password-stepup")
        tap("Use Another Method"); shot("methods"); tap("Use your password"); shot("by-password")
        app.secureTextFields.firstMatch.tap(); app.secureTextFields.firstMatch.typeText("wrong\n"); wait(1); shot("wrong")
        app.secureTextFields.firstMatch.tap(); app.secureTextFields.firstMatch.typeText("correct horse\n"); wait(2); shot("password-saved")
        tap("Change, Username"); shot("username")
        app.buttons["Close"].firstMatch.tap(); wait(1)
        app.swipeUp(); shot("account2")
        tap("Only Me"); shot("only-me")
        tap("Request Export"); wait(1); shot("export")
        tap("Delete Account"); wait(1); shot("delete")
        let confirm = app.textFields["delete-confirm"].firstMatch
        confirm.tap(); confirm.typeText("knightowl_88"); wait(0.5); shot("delete-typed")
        app.buttons["delete-final"].firstMatch.tap(); wait(2); shot("delete-after")
    }

    func testSettings() {
        launch("/settings"); shot("list"); app.swipeUp(); shot("list2"); app.swipeUp(); shot("list3")
        for page in ["board", "pieces", "sounds", "training", "appearance", "notifications", "connected"] {
            launch("/settings/\(page)"); shot(page); app.swipeUp(); shot("\(page)2"); app.swipeUp(); shot("\(page)3")
        }
        launch("app:blockedPlayers"); shot("blocked"); tap("Unblock salty_sven"); shot("unblocked")
        launch("/settings/training", as: "non-member"); shot("members-only")
    }

    func testLichess() {
        launch("/settings/connected", as: "new-user"); shot("none")
        app.swipeUp()
        tap("Connect Lichess"); wait(2); shot("system-question")
        let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cancel = board.buttons["Cancel"].firstMatch
        if cancel.waitForExistence(timeout: 5) { cancel.tap() }
        wait(1.5); shot("cancelled")
        XCTAssertTrue(app.buttons["Connect Lichess"].firstMatch.waitForExistence(timeout: 5))
        tap("Connect Lichess"); wait(2)
        if cancel.waitForExistence(timeout: 5) { cancel.tap() }
        wait(1); shot("again")
    }

    func testHelp() {
        launch("/help"); shot("help")
        tap("Coach & review"); shot("topic")
        app.swipeDown(velocity: 3000)
        let search = app.textFields.firstMatch
        search.tap(); search.typeText("limit"); wait(0.6); shot("search")
        search.typeText("zzz"); wait(0.6); shot("none")
        launch("/help#fair-use"); shot("part")
        launch("/help#billing"); shot("part-topic")
        launch("/contact"); shot("contact"); app.swipeUp(); shot("contact2")
        tap("Send Message"); shot("contact-missing")
        launch("/how-we-grade"); shot("grade"); tap("Accuracy"); shot("grade-acc"); tap("Weakness Profile"); shot("grade-weak")
        launch("/privacy"); shot("privacy"); tap("Contents"); shot("contents")
        launch("/licenses"); shot("licences"); app.swipeUp(); app.swipeUp(); app.swipeUp(); app.swipeUp(); shot("licences2")
        launch("/privacy", as: "signed-out")
        let link = app.links["Delete Your Account"].firstMatch
        for _ in 0..<14 where !link.exists || !link.isHittable { app.swipeUp() }
        shot("delete-link")
        if link.exists { link.tap(); wait(1.5); shot("delete-text") }
    }

    func testTurn() {
        launch("/profile"); shot("own"); XCUIDevice.shared.orientation = .landscapeLeft; wait(1.5); shot("own-land")
        app.buttons["profile-tab-games"].firstMatch.tap(); wait(1); shot("games-land")
        launch("/settings"); shot("list-land"); tap("Connected Accounts"); shot("conn-land")
        app.buttons["settings-account"].firstMatch.tap(); wait(1); shot("account-land")
        tap("Change, Email"); shot("email-land"); app.textFields["name@example.com"].firstMatch.tap(); wait(1); shot("email-keyboard-land")
        app.buttons["Close"].firstMatch.tap(); wait(1)
        XCUIDevice.shared.orientation = .portrait; wait(1.5); shot("account-port")
        launch("/profile/edit"); XCUIDevice.shared.orientation = .landscapeLeft; wait(1.5); shot("edit-land")
        launch("/@tal_fan_77"); shot("player-land")
        launch("/help"); shot("help-land")
        launch("/terms"); shot("terms-land")
        launch("app:report"); shot("report-land")
        XCUIDevice.shared.orientation = .portrait; wait(1)
    }

    func testAway() {
        launch("/profile/edit")
        let field = app.textFields["edit-name"].firstMatch
        field.tap(); field.typeText("ZZ")
        XCUIDevice.shared.press(.home); wait(2); app.activate(); wait(1); shot("back-from-home")
        XCTAssertTrue((field.value as? String)?.contains("ZZ") == true)
    }
}
