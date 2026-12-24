import RCChess

/// A piece with an identity that lives as long as the piece does, so that it can slide.
struct PlacedPiece: Hashable, Sendable {
    let id: String
    var piece: Piece
    var square: Square
    /// Where it slides from; nil when it did not move.
    var from: Square?
    /// The piece shown while it slides, when it changes on arrival: the pawn of a promotion.
    var fromPiece: Piece?

    init(id: String, piece: Piece, square: Square, from: Square? = nil, fromPiece: Piece? = nil) {
        self.id = id
        self.piece = piece
        self.square = square
        self.from = from
        self.fromPiece = fromPiece
    }

    /// One per piece, named after its first square.
    static func all(in placement: BoardPlacement) -> [PlacedPiece] {
        placement.occupied.map { PlacedPiece(id: name($0.piece, $0.square), piece: $0.piece, square: $0.square) }
    }

    fileprivate static func name(_ piece: Piece, _ square: Square) -> String {
        "\(piece.side.rawValue)\(piece.kind.rawValue)@\(square.name)"
    }
}

/// Matches the pieces on the board to the next position (a port of `diffPieces` in the web board's geometry.ts).
struct PieceDiff {
    var pieces: [PlacedPiece]
    /// Captured, also the pawn taken in passing: they fade out.
    var removed: [PlacedPiece]

    /// `move` decides the unclear cases. `generation` keeps the names of new pieces unique.
    init(from before: [PlacedPiece], to placement: BoardPlacement, move: BoardMove? = nil, generation: Int = 0) {
        let wants = placement.occupied
        var free = Array(repeating: true, count: before.count)
        var found: [PlacedPiece?] = Array(repeating: nil, count: wants.count)

        func take(_ old: Int, for want: Int, slides: Bool) {
            free[old] = false
            let was = before[old]
            let (square, piece) = wants[want]
            found[want] = PlacedPiece(
                id: was.id, piece: piece, square: square, from: slides ? was.square : nil,
                fromPiece: was.piece == piece ? nil : was.piece)
        }

        // 1. Squares that did not change.
        for (i, want) in wants.enumerated() {
            if let old = before.indices.first(where: { free[$0] && before[$0].square == want.square && before[$0].piece == want.piece }) {
                take(old, for: i, slides: false)
            }
        }

        // 2. The known move, also a promotion.
        if let move, let i = wants.indices.first(where: { found[$0] == nil && wants[$0].square == move.to }),
            let old = before.indices.first(where: { free[$0] && before[$0].square == move.from })
        {
            let (was, now) = (before[old].piece, wants[i].piece)
            if was == now || was == Piece(now.side, .pawn) { take(old, for: i, slides: true) }
        }

        func takeNearest(for i: Int, piece: Piece, within limit: Int) {
            var best: (old: Int, distance: Int)?
            for old in before.indices where free[old] && before[old].piece == piece {
                let square = before[old].square
                let distance = abs(square.file - wants[i].square.file) + abs(square.rank - wants[i].square.rank)
                if distance <= limit, distance < best?.distance ?? .max { best = (old, distance) }
            }
            if let best { take(best.old, for: i, slides: true) }
        }

        // 3. The nearest equal piece: the rook of a castling, moves without a hint, jumps over several plies.
        for i in wants.indices where found[i] == nil { takeNearest(for: i, piece: wants[i].piece, within: .max) }
        // 4. A pawn that vanished nearby: a promotion without a hint.
        for i in wants.indices where found[i] == nil { takeNearest(for: i, piece: Piece(wants[i].piece.side, .pawn), within: 2) }

        // 5. The rest is new and appears in place.
        pieces = wants.indices.map { i in
            found[i]
                ?? PlacedPiece(
                    id: "\(PlacedPiece.name(wants[i].piece, wants[i].square))#\(generation)", piece: wants[i].piece,
                    square: wants[i].square)
        }
        removed = before.indices.filter { free[$0] }.map { before[$0] }
    }
}
