import CoreGraphics
import RCChess
import RCDesign

extension Square {
    /// "e4, white knight": what a person hears for a square is built from this and the piece on it.
    var spokenName: String { name }

    /// Where the square is drawn: column from the left, row from the top.
    func displayPosition(_ orientation: Side) -> (column: Int, row: Int) {
        orientation == .white ? (index & 7, index >> 3) : (7 - index & 7, 7 - index >> 3)
    }

    /// The square drawn at a column and a row. Nil outside the board.
    init?(column: Int, row: Int, orientation: Side) {
        guard (0..<8).contains(column), (0..<8).contains(row) else { return nil }
        self.init(index: orientation == .white ? row * 8 + column : (7 - row) * 8 + (7 - column))
    }

    /// The square under a point, given as shares of the board's width and height. Nil outside the board.
    init?(at point: CGPoint, orientation: Side) {
        guard point.x >= 0, point.x < 1, point.y >= 0, point.y < 1 else { return nil }
        self.init(column: Int(point.x * 8), row: Int(point.y * 8), orientation: orientation)
    }

    /// The centre in a space `side` wide.
    func centre(_ orientation: Side, in side: CGFloat) -> CGPoint {
        let (column, row) = displayPosition(orientation)
        return CGPoint(x: (CGFloat(column) + 0.5) * side / 8, y: (CGFloat(row) + 0.5) * side / 8)
    }

    /// One step on the drawn board, so up is up in both orientations. Stops at the edge.
    func stepped(_ direction: BoardDirection, orientation: Side) -> Square {
        let (column, row) = displayPosition(orientation)
        let next: Square? =
            switch direction {
            case .up: Square(column: column, row: row - 1, orientation: orientation)
            case .down: Square(column: column, row: row + 1, orientation: orientation)
            case .left: Square(column: column - 1, row: row, orientation: orientation)
            case .right: Square(column: column + 1, row: row, orientation: orientation)
            case .rowStart: Square(column: 0, row: row, orientation: orientation)
            case .rowEnd: Square(column: 7, row: row, orientation: orientation)
            }
        return next ?? self
    }
}

enum BoardDirection {
    case up, down, left, right, rowStart, rowEnd
}

extension Piece {
    /// The owner's picture of this piece.
    var picture: RCPiece {
        switch (side, kind) {
        case (.white, .king): .wK
        case (.white, .queen): .wQ
        case (.white, .rook): .wR
        case (.white, .bishop): .wB
        case (.white, .knight): .wN
        case (.white, .pawn): .wP
        case (.black, .king): .bK
        case (.black, .queen): .bQ
        case (.black, .rook): .bR
        case (.black, .bishop): .bB
        case (.black, .knight): .bN
        case (.black, .pawn): .bP
        }
    }

    /// "white knight".
    var spokenName: String { "\(side == .white ? "white" : "black") \(kind.name)" }
}

/// The pieces of a FEN. Tolerant: unreadable parts are skipped. Whether the position is legal chess is not its business.
public struct BoardPlacement: Hashable, Sendable {
    private var pieces: [Piece?]

    public init(fen: String) {
        pieces = Array(repeating: nil, count: 64)
        for (row, rank) in Self.field(fen).split(separator: "/", omittingEmptySubsequences: false).prefix(8).enumerated() {
            var file = 0
            for character in rank where file < 8 {
                if let gap = character.wholeNumberValue, (1...8).contains(gap) {
                    file += gap
                } else if let piece = Piece(fenLetter: character) {
                    pieces[row * 8 + file] = piece
                    file += 1
                }
            }
        }
    }

    public subscript(square: Square) -> Piece? { pieces[square.index] }

    /// Every piece, a8 first.
    public var occupied: [(square: Square, piece: Piece)] {
        Square.all.compactMap { square in self[square].map { (square, $0) } }
    }

    public func king(of side: Side) -> Square? { Square.all.first { self[$0] == Piece(side, .king) } }

    /// A pawn that moves onto its last rank.
    public func isPromotion(from: Square, to: Square) -> Bool {
        guard let piece = self[from], piece.kind == .pawn else { return false }
        return to.rank == (piece.side == .white ? 7 : 0)
    }

    private static func field(_ fen: String) -> Substring {
        fen.split(whereSeparator: \.isWhitespace).first ?? ""
    }

    /// Eight ranks of piece letters and digits, each eight files long. A board that fails this is not drawn.
    public static func isValid(fen: String) -> Bool {
        let ranks = field(fen).split(separator: "/", omittingEmptySubsequences: false)
        return ranks.count == 8
            && ranks.allSatisfy { rank in
                var files = 0
                var afterDigit = false
                for character in rank {
                    if let gap = character.wholeNumberValue, (1...8).contains(gap), character.isASCII {
                        if afterDigit { return false }
                        files += gap
                        afterDigit = true
                    } else if Piece(fenLetter: character) != nil {
                        files += 1
                        afterDigit = false
                    } else {
                        return false
                    }
                }
                return files == 8
            }
    }

    /// The side to move in the FEN; White when it does not say.
    public static func sideToMove(fen: String) -> Side {
        let fields = fen.split(whereSeparator: \.isWhitespace)
        return fields.count > 1 && fields[1] == "b" ? .black : .white
    }
}
