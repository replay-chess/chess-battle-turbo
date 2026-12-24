import Foundation
import RCChess
import Testing

@testable import RCBoard

/// The work of the main thread for one change of the board. A frame at 120 Hz has 8.3 ms. Counted is the thread's own
/// processor time, so other work on the machine does not matter.
@MainActor
@Suite("Board speed")
struct SpeedTests {
    private static let frame = 1000.0 / 120

    private func milliseconds(_ work: () -> Void) -> Double {
        let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        work()
        return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start) / 1_000_000
    }

    @Test("a move, a selection and a drag stay far inside a frame")
    func update() throws {
        let stage = BoardStage()
        let around = BoardSurroundings(size: CGSize(width: 440, height: 440), scale: 3)
        var chess = Chess()
        func show(_ model: BoardModel, _ overlay: BoardOverlay = BoardOverlay()) {
            stage.update(model: model, style: BoardStyle(), look: .live, overlay: overlay, surroundings: around)
        }
        let first = milliseconds { show(BoardModel(fen: chess.fen)) }
        var moves: [Double] = []
        var touches: [Double] = []
        // The first legal move by name, for 120 plies: captures, checks and castling come up on the way.
        for _ in 0..<120 {
            guard let uci = chess.legalUCIMoves.map(\.uci).min(), let move = BoardMove(uci: uci), chess.play(move) != nil else { break }
            let model = BoardModel(
                fen: chess.fen, lastMove: move, check: chess.isCheck ? chess.king(chess.turn) : nil, input: .move(chess.turn, chess.boardTargets))
            moves.append(milliseconds { show(model) })
            guard let (from, targets) = chess.boardTargets.max(by: { $0.value.count < $1.value.count }) else { continue }
            touches.append(milliseconds { show(model, BoardOverlay(selection: from, targets: Array(targets))) })
        }
        try #require(moves.count > 40 && touches.count > 40)
        func line(_ name: String, _ times: [Double]) -> String {
            let sorted = times.sorted()
            return String(format: "%@ median %.2f ms, 95 %% %.2f ms, worst %.2f ms", name, sorted[sorted.count / 2], sorted[sorted.count * 95 / 100], sorted.last!)
        }
        print("BOARD CPU:", String(format: "first picture %.1f ms;", first), line("move", moves) + ";", line("touch", touches))
        #expect(moves.sorted()[moves.count * 95 / 100] < Self.frame / 2)
        #expect(touches.sorted()[touches.count * 95 / 100] < Self.frame / 2)
    }
}
