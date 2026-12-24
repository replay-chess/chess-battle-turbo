import XCTest

/// Hands and eyes for the game screen: moves by touch, reads the position the way VoiceOver does, takes pictures.
@MainActor
struct GameRobot {
    let app = XCUIApplication()

    // MARK: Start

    func launch(_ scenario: String = "member-default", game ref: String, socket: String? = nil, more: [String] = []) {
        app.launchArguments = ["-RCFixtures", scenario, "-RCRoute", "/game/\(ref)"] + (socket.map { ["-RCSocket", $0] } ?? []) + more
        app.launch()
        XCTAssertTrue(board.waitForExistence(timeout: 30), "no board")
    }

    // MARK: Things on the screen

    func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }
    var board: XCUIElement { element("board") }
    var card: XCUIElement { element("game-over") }
    func button(_ title: String) -> XCUIElement { app.buttons[title].firstMatch }
    func button(startingWith title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    }
    func text(containing part: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    /// "White", "Black" or "" for a watcher: from the board's own words.
    var myColor: String {
        let label = board.label
        return label.contains("You are White") ? "White" : label.contains("You are Black") ? "Black" : ""
    }

    // MARK: Moves

    private func isWhiteBelow() -> Bool { element("square-a1").frame.midY > element("square-a8").frame.midY }

    func square(_ name: String, whiteBelow: Bool = true) -> XCUICoordinate {
        let file = CGFloat(name.utf8.first! - 97), rank = CGFloat(Int(name.suffix(1))!)
        let x = whiteBelow ? file + 0.5 : 7.5 - file, y = whiteBelow ? 8.5 - rank : rank - 0.5
        return board.coordinate(withNormalizedOffset: CGVector(dx: x / 8, dy: y / 8))
    }

    /// "e2e4", by two taps or by a drag; "e7e8q" takes the piece in the picker.
    func move(_ uci: String, drag: Bool = false, whiteBelow: Bool = true) {
        let from = square(String(uci.prefix(2)), whiteBelow: whiteBelow), to = square(String(uci.dropFirst(2).prefix(2)), whiteBelow: whiteBelow)
        if drag {
            from.press(forDuration: 0.05, thenDragTo: to)
        } else {
            from.tap()
            to.tap()
        }
        if let piece = uci.dropFirst(4).first {
            let name = ["q": "queen", "r": "rook", "b": "bishop", "n": "knight"][piece]!
            let choice = app.buttons["promote-\(name)"].firstMatch
            if choice.waitForExistence(timeout: 3) { choice.tap() }
        }
    }

    /// The piece on a square: "white pawn", "empty".
    func piece(on square: String) -> String {
        element("square-\(square)").label.replacingOccurrences(of: "\(square), ", with: "")
    }

    /// Waits until the piece that stood on `from` is on `to`.
    func waitForMove(_ uci: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        let to = String(uci.dropFirst(2).prefix(2))
        let arrived = expect(element("square-\(to)"), "NOT label CONTAINS 'empty' AND value CONTAINS 'last move'", timeout: timeout)
        XCTAssertTrue(arrived, "\(uci) did not arrive: \(element("square-\(to)").label), \(String(describing: element("square-\(to)").value))", file: file, line: line)
    }

    func expect(_ thing: XCUIElement, _ format: String, timeout: TimeInterval = 10) -> Bool {
        let found = XCTNSPredicateExpectation(predicate: NSPredicate(format: format), object: thing)
        return XCTWaiter().wait(for: [found], timeout: timeout) == .completed
    }

    // MARK: Pictures

    /// Saves the screen in the folder `TEST_RUNNER_RC_SHOTS` of the Mac, when there is one.
    func snap(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["RC_SHOTS"] else { return }
        let place = URL(filePath: folder)
        try? FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: place.appending(path: "\(name).png"))
    }
}
