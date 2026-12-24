import RCChess
import RCDesign
import Testing

@testable import RCBoard

/// The cases of apps/web/components/board/logic.test.ts.
@Suite("Board logic")
struct LogicTests {
    private typealias Selection = BoardLogic.Selection

    private func logic(_ input: BoardInput, fen: String = start, premove: String? = nil) -> BoardLogic {
        BoardLogic(placement: BoardPlacement(fen: fen), input: input, premove: premove.flatMap(BoardMove.init(uci:)))
    }

    private var white: BoardLogic { logic(.move(.white, ["e2": ["e3", "e4"], "g1": ["f3", "h3"]])) }
    private let e2 = Selection(square: "e2", mode: .move)
    private let g1 = Selection(square: "g1", mode: .move)

    @Test func taps() {
        #expect(white.tap("e2", selected: nil) == .select(e2))
        #expect(white.tap("e7", selected: nil) == .none)
        #expect(white.tap("e4", selected: nil) == .none)
        #expect(white.tap("e4", selected: e2) == .move(from: "e2", to: "e4", mode: .move, promotes: false))
        #expect(white.tap("e2", selected: e2) == .deselect)
        #expect(white.tap("e5", selected: e2) == .deselect)
        #expect(white.tap("g1", selected: e2) == .select(g1))
        #expect(white.tap("e7", selected: e2) == .illegal(from: "e2", to: "e7"))
    }

    @Test("a selection whose piece is gone is no selection")
    func stale() {
        let after = logic(.move(.white, [:]), fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1")
        #expect(after.tap("e3", selected: e2) == .none)
    }

    @Test func drops() {
        #expect(white.drop(on: "f3", selected: g1) == .move(from: "g1", to: "f3", mode: .move, promotes: false))
        #expect(white.drop(on: "g4", selected: g1) == .illegal(from: "g1", to: "g4"))
        #expect(white.drop(on: "g1", selected: g1) == .none)
        #expect(white.drop(on: nil, selected: g1) == .none)
    }

    @Test func promotion() {
        let board = logic(.move(.white, ["b7": ["b8"]]), fen: "8/1P3k2/8/8/8/8/8/4K3 w - - 0 1")
        #expect(
            board.tap("b8", selected: Selection(square: "b7", mode: .move))
                == .move(from: "b7", to: "b8", mode: .move, promotes: true))
    }

    @Test func premoves() {
        let board = logic(.premove(.white, ["g1": ["f3", "h3", "e2"]]))
        let premove = Selection(square: "g1", mode: .premove)
        #expect(board.tap("g1", selected: nil) == .select(premove))
        #expect(board.tap("f3", selected: premove) == .move(from: "g1", to: "f3", mode: .premove, promotes: false))
        #expect(logic(.premove(.white, [:]), premove: "g1f3").tap("g1", selected: nil) == .cancelPremove)
        // The turn arrived: the same selection now plays.
        #expect(
            logic(.move(.white, ["g1": ["f3"]])).tap("f3", selected: premove)
                == .move(from: "g1", to: "f3", mode: .move, promotes: false))
    }

    @Test func locked() {
        #expect(logic(.locked()).tap("e2", selected: nil) == .locked)
        #expect(logic(.locked()).tap("e4", selected: nil) == .none)
        #expect(logic(.none).tap("e2", selected: nil) == .none)
    }

    @Test func drawing() {
        var drawing = BoardDrawing()
        let green = BoardArrow(from: "e2", to: "e4", paint: .line(.pv1))
        let red = BoardArrow(from: "e2", to: "e4", paint: .line(.pv5))
        drawing.toggle(green)
        #expect(drawing.arrows == [green])
        drawing.toggle(red)
        #expect(drawing.arrows == [red])
        drawing.toggle(red)
        #expect(drawing.isEmpty)
        drawing.toggle("e4", .green)
        drawing.toggle("e4", .red)
        #expect(drawing.marks == ["e4": .red])
        drawing.toggle("e4", .red)
        #expect(drawing.isEmpty)
    }
}
