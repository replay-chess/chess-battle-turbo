import XCTest

/// Whole games against the server on this Mac, played by touch. Not part of the normal run: they need a one-time ticket
/// in `RC_SIGN_IN_TICKET` (`rig ticket E`) and games that wait for this person: `RC_GAMES="name:ref:most moves[:kill after]"`
/// for the computer, a file with the ref for the scripted player of the rig (`gameOnRequest`).
///
///     TEST_RUNNER_RC_SIGN_IN_TICKET=… TEST_RUNNER_RC_GAMES=mate:c…:60 scripts/test.sh --ui GameLiveUITests/testComputerGames
@MainActor
final class GameLiveUITests: XCTestCase {
    private let robot = GameRobot()
    private var environment: [String: String] { ProcessInfo.processInfo.environment }

    override func setUp() async throws {
        continueAfterFailure = false
        try XCTSkipIf(ProcessInfo.processInfo.environment["RC_SIGN_IN_TICKET"] == nil, "no ticket")
    }

    private func launch(_ ref: String, signsIn: Bool = true) {
        if signsIn { signIn() }
        robot.app.launchArguments = ["-RCServer", "local", "-RCRoute", "/game/\(ref)"]
        robot.app.launchEnvironment = [:]
        robot.app.launch()
        let isThere = robot.board.waitForExistence(timeout: 90)
        if !isThere { robot.snap("no-board") }
        XCTAssertTrue(isThere, "no board")
    }

    /// On its own: signing in forgets the address the app was started with. Who is signed in already stays: a ticket after a
    /// sign-out in the same moment is refused at times.
    private func signIn() {
        let account = robot.element("topbar-account")
        func isMe() -> Bool { account.exists && (account.value as? String)?.contains("TestPlayer\(environment["RC_USER"] ?? "E")") == true }
        robot.app.launchArguments = ["-RCServer", "local"]
        robot.app.launchEnvironment = [:]
        robot.app.launch()
        _ = account.waitForExistence(timeout: 15)
        if !isMe() {
            robot.app.terminate()
            robot.app.launchEnvironment = ["RC_SIGN_IN_TICKET": environment["RC_SIGN_IN_TICKET"]!]
            robot.app.launch()
            for _ in 0..<60 where !isMe() { Thread.sleep(forTimeInterval: 1) }
        }
        XCTAssertTrue(isMe(), "not signed in")
        robot.app.terminate()
    }

    /// The game against the scripted player starts its clocks at once, so it is made when the app is signed in: this
    /// writes "signed-in" into the pictures' folder and waits for a file "game" with the ref.
    private func gameOnRequest() throws -> String {
        let folder = URL(filePath: try XCTUnwrap(environment["RC_SHOTS"], "RC_SHOTS is missing"))
        try Data().write(to: folder.appending(path: "signed-in"))
        for _ in 0..<240 {
            if let ref = try? String(contentsOf: folder.appending(path: "game"), encoding: .utf8), !ref.isEmpty {
                return ref.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        throw XCTSkip("nobody made a game")
    }

    private func say(_ text: String) { print("LIVE \(text)") }

    /// Only builds: a ticket lives for ten minutes, a build on a busy Mac can take longer.
    func testNothing() {}

    // MARK: Against the computer

    /// Plays the hints of the app until each game is over, or resigns after `most` moves. With a fourth number the app is
    /// killed after that many own moves and started again without a ticket: the game must go on where it was.
    func testComputerGames() throws {
        let games = try XCTUnwrap(environment["RC_GAMES"], "RC_GAMES is missing").split(separator: ",").map { $0.split(separator: ":").map(String.init) }
        for (n, game) in games.enumerated() {
            computerGame(name: game[0], ref: game[1], most: Int(game[2]) ?? 60, kill: game.count > 3 ? Int(game[3]) : nil, isFirst: n == 0)
        }
    }

    private func computerGame(name: String, ref: String, most: Int, kill: Int?, isFirst: Bool) {
        launch(ref, signsIn: isFirst)
        let ready = robot.button("I’m Ready")
        if ready.waitForExistence(timeout: 3) {
            robot.snap("\(name)-0-study")
            ready.tap()
        }
        let whiteBelow = robot.myColor == "White"
        if !robot.button("Hint").exists {
            robot.button(startingWith: "More").tap()
            robot.button(startingWith: "Hints and Undo").tap()
        }
        XCTAssertTrue(robot.button("Hint").waitForExistence(timeout: 10))
        var moves = 0
        while moves < most, !robot.card.exists {
            guard playHint(whiteBelow: whiteBelow, drag: moves.isMultiple(of: 3)) else { break }
            moves += 1
            if moves == 3 { robot.snap("\(name)-1-playing") }
            if moves == kill {
                Thread.sleep(forTimeInterval: 2)
                let before = position()
                robot.app.terminate()
                launch(ref, signsIn: false)
                XCTAssertEqual(position(), before, "the game did not go on where it was")
                say("\(name): killed after \(moves) moves and resumed")
                robot.snap("\(name)-2-resumed")
            }
        }
        if !robot.card.waitForExistence(timeout: 5) {
            robot.button(startingWith: "More").tap()
            robot.button("Resign…").tap()
            XCTAssertTrue(robot.button("Resign").waitForExistence(timeout: 5))
            robot.button("Resign").tap()
        }
        XCTAssertTrue(robot.card.waitForExistence(timeout: 20))
        robot.snap("\(name)-3-over")
        say("\(name): \(moves) own moves, \(headline())")
        let review = robot.button("See What the Coach Thinks")
        if robot.expect(review, "exists == true AND enabled == true", timeout: 120) {
            say("\(name): review ready")
            robot.snap("\(name)-4-review-ready")
        } else {
            say("\(name): the review was not ready after two minutes")
        }
    }

    /// Asks for two hints, as a player would, and plays the move: "Hint 2 of 2: Nf3 …". The piece is the one that shows
    /// the square as a legal move. False when the game is over.
    private func playHint(whiteBelow: Bool, drag: Bool) -> Bool {
        let hintButton = robot.button("Hint"), hint = robot.element("game-hint")
        for _ in 0..<60 {
            if robot.card.exists { return false }
            if hintButton.exists, hintButton.isEnabled { break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        guard hintButton.exists, hintButton.isEnabled else { return false }
        for _ in 0..<2 where !(hint.exists && hint.label.contains("Hint 2")) {
            hintButton.tap()
            _ = robot.expect(hint, "exists == true", timeout: 30)
        }
        guard robot.expect(hint, "label CONTAINS 'Hint 2'", timeout: 20) else { return false }
        let color = whiteBelow ? "white" : "black", rank = whiteBelow ? "1" : "8"
        let words = hint.label.replacingOccurrences(of: "Hint 2 of 2: ", with: "").split(separator: " ").map(String.init)
        guard let san = words.first(where: { $0.contains(where: \.isNumber) || $0.hasPrefix("O-O") }) else { return false }
        if san.hasPrefix("O-O") {
            robot.move("e\(rank)" + (san.hasPrefix("O-O-O") ? "c" : "g") + rank, whiteBelow: whiteBelow)
            return true
        }
        let parts = san.split(separator: "=")
        let squares = parts[0].filter { $0.isNumber || ($0.isLowercase && $0 != "x") }
        let to = String(squares.suffix(2)), known = String(squares.dropLast(2))
        let kind = ["K": "king", "Q": "queen", "R": "rook", "B": "bishop", "N": "knight"][String(san.prefix(1))] ?? "pawn"
        let promotion = parts.count > 1 ? parts[1].prefix(1).lowercased() : ""
        let mine = robot.app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'square-' AND label ENDSWITH %@", "\(color) \(kind)"))
        let target = robot.element("square-\(to)")
        for name in mine.allElementsBoundByIndex.map({ $0.identifier.replacingOccurrences(of: "square-", with: "") }) {
            guard known.allSatisfy({ name.contains($0) }) else { continue }
            robot.square(name, whiteBelow: whiteBelow).tap()
            guard (target.value as? String)?.contains("legal move") == true else { continue }
            if drag {
                robot.move(name + to + promotion, drag: true, whiteBelow: whiteBelow)
            } else {
                robot.square(to, whiteBelow: whiteBelow).tap()
                let names = ["q": "queen", "r": "rook", "b": "bishop", "n": "knight"]
                if let piece = names[promotion] { robot.app.buttons["promote-\(piece)"].firstMatch.tap() }
            }
            return true
        }
        return false
    }

    /// Every square, for comparing.
    private func position() -> [String] {
        ["a", "b", "c", "d", "e", "f", "g", "h"].flatMap { file in (1...8).map { "\(file)\($0) \(robot.piece(on: "\(file)\($0)"))" } }
    }

    private func headline() -> String {
        let words = robot.card.staticTexts.allElementsBoundByIndex.prefix(4).map(\.label)
        return words.joined(separator: " | ")
    }

    // MARK: Against a person (the scripted player of the rig)

    /// Plays any legal move whenever it is our turn, until the game ends. `RC_BACKGROUND`: after that many moves the app
    /// goes to the background for some seconds and has to come back into the running game.
    func testAgainstAPerson() throws {
        signIn()
        launch(try gameOnRequest(), signsIn: false)
        let name = environment["RC_NAME"] ?? "live-person", background = Int(environment["RC_BACKGROUND"] ?? "")
        let ready = robot.button(startingWith: "I’m Ready")
        if ready.waitForExistence(timeout: 5) {
            robot.snap("\(name)-0-study")
            ready.tap()
        }
        var moves = 0
        let most = Int(environment["RC_MOVES"] ?? "") ?? 80
        let end = Date.now + 420
        while moves < most, Date.now < end, !robot.card.exists {
            if robot.button("Accept").exists {
                robot.snap("\(name)-offer")
                robot.button("Accept").tap()
                say("\(name): accepted an offer")
                continue
            }
            guard playAnything() else {
                Thread.sleep(forTimeInterval: 0.3)
                continue
            }
            moves += 1
            if moves == 2 { robot.snap("\(name)-1-playing") }
            if moves == background {
                XCUIDevice.shared.press(.home)
                Thread.sleep(forTimeInterval: Double(environment["RC_AWAY"] ?? "") ?? 12)
                robot.app.activate()
                XCTAssertTrue(robot.board.waitForExistence(timeout: 10))
                XCTAssertTrue(robot.text(containing: "Reconnecting").waitForNonExistence(timeout: 15), "still reconnecting")
                say("\(name): back from the background after move \(moves)")
                robot.snap("\(name)-2-back")
            }
        }
        XCTAssertTrue(robot.card.waitForExistence(timeout: 60), "the game did not end")
        robot.snap("\(name)-3-over")
        say("\(name): \(moves) own moves, \(headline())")
    }

    /// One legal move of ours, found the way a VoiceOver user finds it: a piece of ours, then a square that says "legal move".
    private func playAnything() -> Bool {
        let color = robot.myColor
        guard !color.isEmpty, !robot.board.label.contains("locked") else { return false }
        // In check the seat says "Check" in place of "Your move".
        let inCheck = robot.text(containing: "Check · block").exists
        guard inCheck || robot.text(containing: "Your move").exists else { return false }
        let whiteBelow = color == "White"
        let mine = robot.app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'square-' AND label CONTAINS %@", color.lowercased() + " "))
        for piece in mine.allElementsBoundByIndex.map(\.identifier).shuffled().prefix(inCheck ? 16 : 10) {
            let from = piece.replacingOccurrences(of: "square-", with: "")
            robot.square(from, whiteBelow: whiteBelow).tap()
            let targets = robot.app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier BEGINSWITH 'square-' AND value CONTAINS 'legal move'"))
            guard targets.count > 0 else { continue }
            let to = targets.element(boundBy: Int.random(in: 0..<targets.count)).identifier.replacingOccurrences(of: "square-", with: "")
            robot.square(to, whiteBelow: whiteBelow).tap()
            let queen = robot.app.buttons["promote-queen"].firstMatch
            if (to.hasSuffix("8") || to.hasSuffix("1")), queen.waitForExistence(timeout: 0.5) { queen.tap() }
            return true
        }
        return false
    }
}
