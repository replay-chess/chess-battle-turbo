import CoreGraphics
import RCChess
import RCDesign
import Testing

@testable import RCBoard

let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

extension Square: ExpressibleByStringLiteral {
    public init(stringLiteral name: String) { self.init(name)! }
}

func piece(_ letter: Character) -> Piece { Piece(fenLetter: letter)! }

/// The cases of apps/web/components/board/geometry.test.ts.
@Suite("Board geometry")
struct GeometryTests {
    @Test func displayPositions() {
        #expect(("a8" as Square).displayPosition(.white) == (0, 0))
        #expect(("h1" as Square).displayPosition(.white) == (7, 7))
        #expect(("e4" as Square).displayPosition(.white) == (4, 4))
        #expect(("h1" as Square).displayPosition(.black) == (0, 0))
        #expect(("a8" as Square).displayPosition(.black) == (7, 7))
        #expect(("e4" as Square).displayPosition(.black) == (3, 3))
    }

    @Test("every square round-trips through a point", arguments: Side.allCases)
    func points(side: Side) {
        for square in Square.all {
            #expect(Square(at: square.centre(side, in: 1), orientation: side) == square)
            let (column, row) = square.displayPosition(side)
            #expect(Square(column: column, row: row, orientation: side) == square)
        }
    }

    @Test func pointsOutside() {
        #expect(Square(at: CGPoint(x: -0.01, y: 0.5), orientation: .white) == nil)
        #expect(Square(at: CGPoint(x: 0.5, y: 1), orientation: .white) == nil)
        #expect(Square(at: CGPoint(x: CGFloat.nan, y: 0.5), orientation: .white) == nil)
    }

    @Test("the keyboard moves on the drawn board", arguments: [
        ("e2", BoardDirection.up, Side.white, "e3"), ("e2", .up, .black, "e1"), ("e2", .right, .white, "f2"),
        ("e2", .right, .black, "d2"), ("a8", .up, .white, "a8"), ("c5", .rowStart, .white, "a5"), ("c5", .rowEnd, .black, "a5"),
    ] as [(Square, BoardDirection, Side, Square)])
    func steps(from: Square, direction: BoardDirection, side: Side, to: Square) {
        #expect(from.stepped(direction, orientation: side) == to)
    }

    @Test func placement() {
        let board = BoardPlacement(fen: start)
        #expect(board.occupied.count == 32)
        #expect(board["e1"] == piece("K"))
        #expect(board["d8"] == piece("q"))
        #expect(board["e4"] == nil)
        #expect(board.king(of: .black) == "e8")
        #expect(BoardPlacement(fen: "").occupied.isEmpty)
        #expect(BoardPlacement(fen: "8/8/8/8/8/8/8/8 w - - 0 1").occupied.isEmpty)
        #expect(BoardPlacement(fen: "x7/8/8/8/8/8/8/K7")["a1"] == piece("K"))
    }

    @Test(arguments: [
        (start, true), ("8/8/8/8/8/8/8/8", true), ("", false), ("8/8/8/8/8/8/8", false), ("44/8/8/8/8/8/8/8", false),
        ("9/8/8/8/8/8/8/8", false), ("x7/8/8/8/8/8/8/K7", false), ("pppppppp1/8/8/8/8/8/8/8", false),
    ])
    func validity(fen: String, valid: Bool) { #expect(BoardPlacement.isValid(fen: fen) == valid) }

    @Test func promotionMoves() {
        let board = BoardPlacement(fen: "8/1P3k2/8/8/8/8/5p2/4K3 w - - 0 1")
        #expect(board.isPromotion(from: "b7", to: "b8"))
        #expect(board.isPromotion(from: "f2", to: "f1"))
        #expect(!board.isPromotion(from: "e1", to: "e2"))
        #expect(!board.isPromotion(from: "f7", to: "f8"))
    }

    @Test func uci() {
        #expect(BoardMove(uci: "e2e4") == BoardMove(from: "e2", to: "e4"))
        #expect(BoardMove(uci: "B7-B8N") == BoardMove(from: "b7", to: "b8", promotion: .knight))
        #expect(BoardMove(uci: "b7b8n")?.uci == "b7b8n")
        for bad in ["Nf3", "", "e2e9", "e7e8k", "e7e8p", "e2e4qq"] { #expect(BoardMove(uci: bad) == nil) }
    }

    @Test func arrows() {
        let knight = ArrowShape(BoardArrow(from: "g1", to: "f3"), orientation: .white)
        #expect(knight.corner == CGPoint(x: 650, y: 550))
        let white = ArrowShape(BoardArrow(from: "e2", to: "e4"), orientation: .white)
        let black = ArrowShape(BoardArrow(from: "e2", to: "e4"), orientation: .black)
        #expect(white.corner == nil)
        #expect(white.start.x == 450 && black.start.x == 350)
        #expect(white.tip == CGPoint(x: 450, y: 464) && white.base == CGPoint(x: 450, y: 506))
    }

    @Test("badges sit at the top-right corner and stay inside")
    func badges() {
        func box(_ square: Square, _ side: Side) -> CGPoint { BadgePlace.origin(of: square, orientation: side, board: 100) }
        #expect(box("e4", .white) == CGPoint(x: 59.375, y: 48.875))
        #expect(box("h8", .white) == CGPoint(x: 95.75, y: 0))
        #expect(box("a1", .black) == CGPoint(x: 95.75, y: 0))
    }

    @Test func endBadgesFollowTheKing() {
        let board = BoardPlacement(fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1")
        #expect(BadgePlace.assetName(.end(.mate), on: "e8", in: board) == "badge_checkmate_black")
        #expect(BadgePlace.assetName(.end(.flag), on: "e1", in: board) == "badge_resign_white")
        #expect(BadgePlace.assetName(.end(.win), on: "e1", in: board) == "badge_winner")
        #expect(BadgePlace.assetName(.grade(.miss), on: "e1", in: board) == "badge_missed_win")
        #expect(BadgePlace.assetName(.grade(.interesting), on: "e1", in: board) == nil)
    }
}

@Suite("Piece diff")
struct PieceDiffTests {
    private func placed(_ fen: String) -> [PlacedPiece] { PlacedPiece.all(in: BoardPlacement(fen: fen)) }
    private func diff(_ from: String, _ to: String, _ move: String? = nil, generation: Int = 0) -> PieceDiff {
        PieceDiff(from: placed(from), to: BoardPlacement(fen: to), move: move.flatMap(BoardMove.init(uci:)), generation: generation)
    }

    @Test func slidesTheMovedPiece() {
        let d = diff(start, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "e2e4")
        #expect(d.pieces.filter { $0.from != nil } == [PlacedPiece(id: "wp@e2", piece: piece("P"), square: "e4", from: "e2")])
        #expect(d.removed.isEmpty)
        #expect(d.pieces.first { $0.square == "e1" }?.id == "wk@e1")
    }

    @Test func worksWithoutTheMove() {
        let d = diff(start, "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1")
        #expect(d.pieces.first { $0.square == "f3" } == PlacedPiece(id: "wn@g1", piece: piece("N"), square: "f3", from: "g1"))
    }

    @Test func capture() {
        let d = diff("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "4k3/8/8/3P4/8/8/8/4K3 b - - 0 1", "e4d5")
        #expect(d.pieces.first { $0.square == "d5" } == PlacedPiece(id: "wp@e4", piece: piece("P"), square: "d5", from: "e4"))
        #expect(d.removed.map(\.id) == ["bp@d5"])
    }

    @Test func castling() {
        let short = diff("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1", "e1g1")
        #expect(short.pieces.first { $0.square == "g1" }?.id == "wk@e1")
        #expect(short.pieces.first { $0.square == "f1" } == PlacedPiece(id: "wr@h1", piece: piece("R"), square: "f1", from: "h1"))
        #expect(short.pieces.first { $0.square == "a1" }?.from == nil)
        #expect(short.removed.isEmpty)
        let long = diff("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2", "e8c8")
        #expect(long.pieces.first { $0.square == "d8" }?.id == "br@a8")
        #expect(long.pieces.first { $0.square == "h8" }?.from == nil)
    }

    @Test func enPassant() {
        let d = diff("4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 2", "4k3/8/4P3/8/8/8/8/4K3 b - - 0 2", "d5e6")
        #expect(d.pieces.first { $0.square == "e6" }?.id == "wp@d5")
        #expect(d.removed.map(\.square) == ["e5"])
    }

    @Test func promotion() {
        let d = diff("8/1P3k2/8/8/8/8/8/4K3 w - - 0 1", "1N6/5k2/8/8/8/8/8/4K3 b - - 0 1", "b7b8n")
        #expect(
            d.pieces.first { $0.square == "b8" }
                == PlacedPiece(id: "wp@b7", piece: piece("N"), square: "b8", from: "b7", fromPiece: piece("P")))
        #expect(d.removed.isEmpty)
        let capture = diff("r7/1P3k2/8/8/8/8/8/4K3 w - - 0 1", "Q7/5k2/8/8/8/8/8/4K3 b - - 0 1")
        #expect(capture.pieces.first { $0.square == "a8" }?.fromPiece == piece("P"))
        #expect(capture.pieces.first { $0.square == "a8" }?.from == "b7")
        #expect(capture.removed.map(\.id) == ["br@a8"])
    }

    @Test func newPieces() {
        let d = diff("4k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k3/8/8/8/8/8/8/R3K3 w - - 0 1", generation: 7)
        #expect(d.pieces.first { $0.square == "a1" } == PlacedPiece(id: "wr@a1#7", piece: piece("R"), square: "a1"))
    }

    @Test func oneStepBack() {
        let after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        let there = diff(start, after, "e2e4")
        let back = PieceDiff(from: there.pieces, to: BoardPlacement(fen: start), move: BoardMove(uci: "e2e4"))
        #expect(back.pieces.first { $0.square == "e2" } == PlacedPiece(id: "wp@e2", piece: piece("P"), square: "e2", from: "e4"))
    }

    @Test func namesStayUnique() {
        let d = diff(start, "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
        #expect(Set(d.pieces.map(\.id)).count == d.pieces.count)
    }
}
