import CoreGraphics
import RCChess
import RCDesign
import Testing

@testable import RCBoard

/// Fingers and keys on a 400 point board, squares of 50.
@MainActor
@Suite("Board input")
struct ControllerTests {
    private let controller = BoardController()
    private let log = Log()

    private final class Log {
        var events: [BoardEvent] = []
        var haptics: [RCHaptic] = []
        var moves: [BoardEvent] { events.filter { if case .selected = $0 { false } else { true } } }
    }

    init() {
        controller.landingTime = .milliseconds(20)
        controller.onEvent = { [log] in log.events.append($0) }
        controller.onHaptic = { [log] in log.haptics.append($0) }
        controller.update(surroundings: BoardSurroundings(size: CGSize(width: 400, height: 400), scale: 2, reduceMotion: true))
    }

    private func show(_ input: BoardInput, fen: String = start, premoves: [BoardMove] = [], style: BoardStyle = BoardStyle()) {
        controller.update(model: BoardModel(fen: fen, premoves: premoves, input: input), style: style, look: .live)
    }

    private func at(_ square: Square) -> CGPoint {
        let box = controller.stage.frame(of: square)
        return CGPoint(x: box.midX, y: box.midY)
    }

    private func tap(_ square: Square) {
        controller.touchDown(at: at(square), playsNow: true)
        controller.touchUp(at: at(square))
    }

    private func drag(_ from: Square, _ to: Square) {
        controller.touchDown(at: at(from), playsNow: true)
        controller.touchMoved(to: CGPoint(x: at(from).x + 20, y: at(from).y))
        controller.touchMoved(to: at(to))
        controller.touchUp(at: at(to))
    }

    private let opening = BoardInput.move(.white, ["e2": ["e3", "e4"], "g1": ["f3", "h3"]])
    private let e4 = BoardMove(from: "e2", to: "e4")

    @Test func tapTap() {
        show(opening)
        tap("e2")
        #expect(controller.selection?.square == "e2")
        tap("e4")
        #expect(log.events == [.selected("e2"), .selected(nil), .move(e4)])
        #expect(log.haptics == [.select])
    }

    @Test("a tap on the selected piece deselects, on another own piece changes")
    func reselect() {
        show(opening)
        tap("e2")
        tap("g1")
        #expect(controller.selection?.square == "g1")
        tap("g1")
        #expect(controller.selection == nil)
        #expect(log.moves.isEmpty)
    }

    @Test func dragDrop() {
        show(opening)
        drag("e2", "e4")
        #expect(log.moves == [.move(e4)])
        #expect(!controller.stage.isLifting)
    }

    @Test("a small movement is still a tap, a drop on the own square keeps the selection")
    func slop() {
        show(opening)
        controller.touchDown(at: at("e2"), playsNow: true)
        controller.touchMoved(to: CGPoint(x: at("e2").x + 7, y: at("e2").y))
        #expect(!controller.ownsTouch)
        controller.touchMoved(to: CGPoint(x: at("e2").x + 9, y: at("e2").y))
        #expect(controller.ownsTouch && controller.stage.isLifting)
        controller.touchUp(at: at("e2"))
        #expect(controller.selection?.square == "e2")
        #expect(log.moves.isEmpty)
    }

    @Test func illegal() {
        show(opening)
        drag("e2", "e5")
        #expect(log.moves == [.illegal(from: "e2", to: "e5")])
        #expect(log.haptics == [.select, .illegalMove])
        #expect(controller.selection?.square == "e2")
    }

    @Test("inside a scroll view a target is played when the finger leaves, and not after a scroll")
    func scrolling() {
        show(opening)
        tap("e2")
        controller.touchDown(at: at("e4"), playsNow: false)
        #expect(log.moves.isEmpty)
        controller.touchUp(at: at("e4"))
        #expect(log.moves == [.move(e4)])

        tap("e2")
        controller.touchDown(at: at("e4"), playsNow: false)
        controller.touchMoved(to: at("e5"))
        controller.touchUp(at: at("e5"))
        #expect(log.moves.count == 1)
    }

    @Test func settings() {
        show(opening, style: BoardStyle(moving: .click))
        #expect(!controller.wantsDrag(at: at("e2")))
        drag("e2", "e4")
        #expect(log.moves.isEmpty)
        tap("e4")
        #expect(log.moves == [.move(e4)])

        log.events = []
        show(opening, style: BoardStyle(moving: .drag))
        #expect(controller.wantsDrag(at: at("e2")) && !controller.wantsDrag(at: at("e7")))
        tap("e2")
        tap("e4")
        #expect(log.moves.isEmpty && controller.selection == nil)
    }

    @Test func twoTapsToConfirm() {
        show(opening, style: BoardStyle(confirmsTaps: true))
        tap("e2")
        tap("e4")
        #expect(controller.confirming == "e4" && log.moves.isEmpty)
        tap("e3")
        #expect(controller.confirming == "e3")
        tap("e3")
        #expect(log.moves == [.move(BoardMove(from: "e2", to: "e3"))])
        // A drag is sure enough.
        log.events = []
        drag("e2", "e4")
        #expect(log.moves == [.move(e4)])
    }

    private let pawn = "8/1P3k2/8/8/8/8/8/4K3 w - - 0 1"
    private let promoting = BoardInput.move(.white, ["b7": ["b8"]])

    @Test func promotion() {
        show(promoting, fen: pawn)
        drag("b7", "b8")
        #expect(controller.promotion?.to == "b8")
        #expect(log.moves == [.promotionOpened(BoardMove(from: "b7", to: "b8"))])
        // The board is behind the picker now.
        tap("e1")
        #expect(controller.selection == nil)
        controller.promote(to: .knight)
        #expect(log.moves.last == .move(BoardMove(from: "b7", to: "b8", promotion: .knight)))
        #expect(controller.promotion == nil)
    }

    @Test func promotionCancelled() {
        show(promoting, fen: pawn)
        drag("b7", "b8")
        #expect(controller.key(.cancel))
        #expect(controller.promotion == nil)
        #expect(log.moves.last == .promotionCancelled("b7"))
        show(promoting, fen: pawn, style: BoardStyle(autoQueen: true))
        drag("b7", "b8")
        #expect(log.moves.last == .move(BoardMove(from: "b7", to: "b8", promotion: .queen)))
    }

    @Test func premoves() {
        let input = BoardInput.premove(.white, ["g1": ["f3", "h3", "e2"]])
        let move = BoardMove(from: "g1", to: "f3")
        show(input)
        drag("g1", "f3")
        #expect(log.moves == [.premove(move)])
        show(input, premoves: [move])
        tap("g1")
        #expect(log.moves.last == .premoveCancelled)
        #expect(log.haptics == [.select, .premove, .premove])
    }

    @Test("the opponent moves while a premove is in the hand: the same drag now plays")
    func turnArrives() {
        show(.premove(.white, ["g1": ["f3", "h3"]]))
        controller.touchDown(at: at("g1"), playsNow: true)
        controller.touchMoved(to: at("g3"))
        #expect(controller.stage.isLifting)
        show(.move(.white, ["g1": ["f3"]]), fen: "rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 2")
        #expect(controller.stage.isLifting)
        controller.touchUp(at: at("f3"))
        #expect(log.moves == [.move(BoardMove(from: "g1", to: "f3"))])
    }

    @Test("the piece in the hand is captured: nothing is left in the hand")
    func capturedInHand() {
        show(.premove(.white, ["g1": ["f3"]]))
        controller.touchDown(at: at("g1"), playsNow: true)
        controller.touchMoved(to: at("g3"))
        show(.move(.white, [:]), fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBqR w KQkq - 0 1")
        #expect(!controller.stage.isLifting && controller.selection == nil)
        controller.touchUp(at: at("f3"))
        #expect(log.moves.isEmpty)
    }

    @Test func locked() async throws {
        show(.locked(draws: true))
        tap("e2")
        #expect(log.events == [.locked("e2")])
        controller.touchDown(at: at("e2"), playsNow: true)
        // As long as it takes: other tests share the main actor.
        for _ in 0..<500 where log.haptics.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(log.haptics == [.arrowStart])
        controller.touchMoved(to: at("e4"))
        controller.touchUp(at: at("e4"))
        #expect(controller.drawing.arrows == [BoardArrow(from: "e2", to: "e4", paint: .line(.pv1))])
        tap("a4")
        #expect(controller.drawing.isEmpty)
    }

    @Test func watching() {
        show(.none)
        tap("e2")
        #expect(log.events.isEmpty)
    }

    @Test func keyboard() {
        show(opening)
        #expect(controller.key(.step(.up)))
        #expect(controller.focus == "e1")
        #expect(controller.key(.step(.up)) && controller.key(.activate))
        #expect(controller.selection?.square == "e2")
        _ = controller.key(.step(.up))
        _ = controller.key(.step(.up))
        #expect(controller.focus == "e4" && controller.key(.activate))
        #expect(log.moves == [.move(e4)])
        #expect(!controller.key(.cancel))
    }

    @Test func speech() {
        show(opening)
        #expect(controller.label(of: "g1") == "g1, white knight")
        #expect(controller.label(of: "e4") == "e4, empty")
        controller.activate("e2")
        #expect(controller.value(of: "e2") == "selected")
        #expect(controller.value(of: "e4") == "legal move")
        controller.activate("e4")
        #expect(log.moves == [.move(e4)])
    }
}
