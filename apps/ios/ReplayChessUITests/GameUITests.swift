import XCTest

/// The game screen with the recorded answers and socket stories of `member-default`.
@MainActor
final class GameUITests: XCTestCase {
    private let robot = GameRobot()

    override func setUp() async throws { continueAfterFailure = false }

    /// A game against the computer: a drag, the reply, two hints, undo, the board's settings, resign, the card.
    func testComputerGame() {
        robot.launch(game: "cmf8klfshmvb3n26ffkbl678w")
        robot.snap("bot-1-start")
        robot.move("e2e4", drag: true)
        XCTAssertTrue(robot.button(startingWith: "1. White, e4").waitForExistence(timeout: 5))
        XCTAssertTrue(robot.button(startingWith: "1. Black, ").waitForExistence(timeout: 20), "the engine does not answer")
        robot.snap("bot-2-reply")

        robot.button("Hint").tap()
        let hint = robot.element("game-hint")
        XCTAssertTrue(hint.waitForExistence(timeout: 20))
        XCTAssertTrue(hint.label.contains("look at your"), hint.label)
        robot.button("Hint").tap()
        XCTAssertTrue(robot.expect(hint, "NOT label CONTAINS 'look at your'"))
        robot.snap("bot-3-hint")

        robot.button("Take back your last move").tap()
        XCTAssertTrue(robot.button(startingWith: "1. White").waitForNonExistence(timeout: 5))
        XCTAssertEqual(robot.piece(on: "e2"), "white pawn")

        robot.move("d2d4")
        XCTAssertTrue(robot.button(startingWith: "1. Black, ").waitForExistence(timeout: 20))

        robot.button(startingWith: "More").tap()
        XCTAssertTrue(robot.button("Board settings").waitForExistence(timeout: 5))
        robot.snap("bot-4-more")
        robot.button("Board settings").tap()
        XCTAssertTrue(robot.text(containing: "Highlight last move").waitForExistence(timeout: 5))
        robot.snap("bot-5-board-settings")
        robot.button("Close").tap()
        XCTAssertTrue(robot.text(containing: "Highlight last move").waitForNonExistence(timeout: 5))

        robot.button(startingWith: "More").tap()
        robot.button("Resign…").tap()
        let confirm = robot.button("Resign")
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        robot.snap("bot-6-resign")
        confirm.tap()
        XCTAssertTrue(robot.card.waitForExistence(timeout: 10))
        XCTAssertTrue(robot.button("New Game").exists)
        XCTAssertTrue(robot.button("Rematch, you play black").exists)
        robot.snap("bot-7-over")
    }

    /// Study, eight moves, mate, and the review as it is written.
    func testFriendGameToCheckmate() {
        robot.launch(game: "cmrh50b6306jk8aecxv603tjf", socket: "friend-game-checkmate")
        let ready = robot.button(startingWith: "I’m Ready")
        XCTAssertTrue(ready.waitForExistence(timeout: 20))
        robot.snap("friend-1-study")
        ready.tap()
        XCTAssertTrue(robot.text(containing: "Make your first move").waitForExistence(timeout: 15))
        robot.snap("friend-2-first-move")
        for (n, uci) in ["c3b5", "c4b5", "e1c1", "d1d7", "h1d1", "b5d7", "b3b8", "d1d8"].enumerated() {
            XCTAssertTrue(robot.expect(robot.board, "label CONTAINS 'You are White.'", timeout: 15))
            if n > 0 { XCTAssertTrue(robot.button(startingWith: "\(9 + n). Black, ").waitForExistence(timeout: 15), "no reply before \(uci)") }
            robot.move(uci, drag: n.isMultiple(of: 2))
        }
        XCTAssertTrue(robot.card.waitForExistence(timeout: 15))
        XCTAssertTrue(robot.text(containing: "You won by checkmate").exists)
        robot.snap("friend-3-over-analysing")
        let review = robot.button("See What the Coach Thinks")
        XCTAssertTrue(robot.expect(review, "exists == true AND enabled == true", timeout: 40), "the review does not get ready")
        robot.snap("friend-4-over-done")
        review.tap()
        XCTAssertTrue(robot.element("screen-review").waitForExistence(timeout: 10))
    }

    /// Our offer is declined, theirs is accepted.
    func testDraw() {
        robot.launch(game: "cmkxd08fzpyrc2x4ns1fh84m8", socket: "draw-offer")
        let whiteBelow = robot.myColor == "White"
        func play(_ uci: String) {
            XCTAssertTrue(robot.expect(robot.board, "NOT label CONTAINS 'locked'", timeout: 15))
            robot.move(uci, whiteBelow: whiteBelow)
            robot.waitForMove(uci)
        }
        play("d6d7")
        robot.button("Offer Draw").tap()
        XCTAssertTrue(robot.text(containing: "declined the draw").waitForExistence(timeout: 15))
        robot.snap("draw-1-declined")
        for uci in ["a8a7", "e6d5", "c6d5", "e8g8", "d7e7", "e7e2"] {
            Thread.sleep(forTimeInterval: 3.4)
            play(uci)
        }
        let accept = robot.button("Accept")
        XCTAssertTrue(accept.waitForExistence(timeout: 15))
        robot.snap("draw-2-offered")
        accept.tap()
        XCTAssertTrue(robot.card.waitForExistence(timeout: 15))
        XCTAssertTrue(robot.text(containing: "Draw").exists)
        robot.snap("draw-3-over")
    }

    /// Mate, the opponent asks for a rematch, the next game opens with the other colour.
    func testRematch() {
        robot.launch(game: "cmqh8zjsvlnuyq7f24owu3g4i", socket: "rematch")
        robot.move("d4e2", whiteBelow: false)
        XCTAssertTrue(robot.card.waitForExistence(timeout: 15))
        let accept = robot.button("Accept")
        XCTAssertTrue(accept.waitForExistence(timeout: 15))
        robot.snap("rematch-1-offered")
        accept.tap()
        XCTAssertTrue(robot.expect(robot.board, "label CONTAINS 'You are White.'", timeout: 20), robot.board.label)
        robot.snap("rematch-2-next-game")
        robot.move("e2e4")
        robot.waitForMove("e7e5")
    }

    func testOpponentLeavesAndReturns() {
        robot.launch(game: "cmbqbm4fgt127rw3kg0p28ov1", socket: "opponent-disconnects-returns")
        XCTAssertTrue(robot.text(containing: "Opponent disconnected").waitForExistence(timeout: 15))
        robot.snap("away-1-gone")
        XCTAssertTrue(robot.text(containing: "martin_k reconnected").waitForExistence(timeout: 20))
        robot.snap("away-2-back")
    }

    func testWatching() {
        robot.launch(game: "cmp2srxthibc4wswkm7bdxtpv", socket: "spectate")
        XCTAssertTrue(robot.text(containing: "watching").waitForExistence(timeout: 15))
        XCTAssertEqual(robot.myColor, "")
        robot.snap("watch-1-game")
        XCTAssertTrue(robot.card.waitForExistence(timeout: 60))
        robot.snap("watch-2-over")
        robot.button("Watch Another Game").tap()
        XCTAssertTrue(robot.text(containing: "zugzwang_zoe").waitForExistence(timeout: 10))
        robot.snap("watch-3-list")
    }

    /// The practice game from a position of a legend: study, the move of the legend, the reveal.
    func testLegendPractice() {
        robot.launch(game: "cmhhzd6ogh2vyuyd4dyi8mrq9")
        let ready = robot.button("I’m Ready")
        XCTAssertTrue(ready.waitForExistence(timeout: 20))
        robot.snap("legend-1-study")
        ready.tap()
        XCTAssertTrue(ready.waitForNonExistence(timeout: 5))
        robot.snap("legend-2-start")
        robot.move("c3b5")
        XCTAssertTrue(robot.button(startingWith: "10. Black, ").waitForExistence(timeout: 20))
        robot.button(startingWith: "More").tap()
        robot.snap("legend-3-more")
        robot.button("Resign…").tap()
        XCTAssertTrue(robot.button("Resign").waitForExistence(timeout: 5))
        robot.button("Resign").tap()
        XCTAssertTrue(robot.card.waitForExistence(timeout: 10))
        XCTAssertTrue(robot.text(containing: "Morphy").waitForExistence(timeout: 10))
        robot.snap("legend-4-over")
        // Below the fold: the comparison with the legend.
        robot.card.swipeUp()
        robot.snap("legend-5-over-more")
    }

    /// Leaving a running game against a person asks first.
    func testLeavingALiveGameAsks() {
        robot.launch(game: "cmtbait8rmurmdru1jnnrkb5e", socket: "live-middlegame")
        let back = robot.app.buttons["topbar-back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(robot.button("Keep Playing").waitForExistence(timeout: 5))
        robot.snap("leave-1-question")
        robot.button("Keep Playing").tap()
        robot.button(startingWith: "More").tap()
        XCTAssertTrue(robot.button("Report This Game").waitForExistence(timeout: 5))
        robot.snap("leave-2-more")
        robot.button("Report This Game").tap()
        XCTAssertTrue(robot.element("screen-report").waitForExistence(timeout: 10))
        robot.snap("leave-3-report")
    }
}

/// Not a pass or fail of a design: how smooth the board is while a piece is dragged and moves are animated.
/// `scripts/test.sh --ui GameSpeedUITests`, the numbers are in the lines "SPEED …" of the log.
@MainActor
final class GameSpeedUITests: XCTestCase {
    private let robot = GameRobot()

    func testDragsAndMoves() {
        robot.launch(game: "cmf8klfshmvb3n26ffkbl678w", more: ["-RCFrames"])
        let frames = robot.element("frames")
        XCTAssertTrue(frames.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 3)
        func measure(_ name: String, _ work: () -> Void) {
            let before = numbers(frames.label)
            work()
            Thread.sleep(forTimeInterval: 0.6)
            let after = numbers(frames.label)
            print("SPEED \(name): \(after[0] - before[0]) frames, \(after[1] - before[1]) late, at \(after[3]) Hz")
        }
        measure("standing still") { Thread.sleep(forTimeInterval: 4) }
        measure("dragging a piece around") {
            for (from, to) in [("e2", "b6"), ("g1", "a7"), ("d2", "h6"), ("b1", "g7")] {
                robot.square(from).press(forDuration: 0.1, thenDragTo: robot.square(to), withVelocity: .slow, thenHoldForDuration: 0.1)
            }
        }
        measure("six moves with answers") {
            for uci in ["e2e4", "g1f3", "f1e2", "e1g1", "b1c3", "a2a3"] {
                robot.move(uci)
                Thread.sleep(forTimeInterval: 2.5)
            }
        }
    }

    private func numbers(_ text: String) -> [Int] {
        let found = text.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        return found.count == 4 ? found : [0, 0, 0, 0]
    }
}
