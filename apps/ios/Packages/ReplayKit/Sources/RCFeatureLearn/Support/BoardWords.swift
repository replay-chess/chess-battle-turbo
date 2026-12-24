import RCBoard
import RCChess
import RCData
import RCDesign

extension BoardModel {
    /// A board of the Learn screens from what an exercise shows.
    init(_ board: ExerciseBoard, orientation: Side, takesMoves: Bool = true) {
        self.init(fen: board.fen, orientation: orientation, transition: .review)
        lastMove = board.lastMove.map { BoardMove(from: $0.from, to: $0.to) }
        check = board.check
        for (square, mark) in board.marks {
            switch mark {
            case .wrongFrom, .wrongTo: highlights[square] = .red
            case .solved: highlights[square] = .green
            case .shown: highlights[square] = .blue
            }
        }
        if let ring = board.ring { rings[ring] = Self.hint }
        if let arrow = board.arrow { arrows = [BoardArrow(from: arrow.from, to: arrow.to, paint: .color(Self.hint))] }
        if let mover = board.mover, takesMoves, let chess = try? Chess(fen: board.fen) {
            input = .move(mover, chess.boardTargets)
        }
    }

    /// The blue of every hint, on the ring and on the arrow [#0369a1].
    private static let hint = RCColorValue(0x0369A1, 0.9)
}

extension SoundCue {
    /// The sound of a move on the board.
    static func of(san: String) -> SoundCue {
        if san.hasSuffix("+") || san.hasSuffix("#") { return .check }
        if san.contains("=") { return .promote }
        if san.hasPrefix("O-O") { return .castle }
        return san.contains("x") ? .capture : .move
    }
}

extension HapticCue {
    static func of(san: String) -> HapticCue {
        if san.hasSuffix("+") || san.hasSuffix("#") { return .check }
        return san.contains("x") ? .capture : .moveLanded
    }
}
