/// Facts about a position that a hint or a review names. Each is read from the board, so the words are true.
extension Chess {
    /// Nothing of its own side guards the piece. Kings do not count, and a pinned guard does.
    func isUndefended(_ square: Square) -> Bool {
        guard let piece = self[square], piece.kind != .king else { return false }
        return attackers(of: square, by: piece.side).isEmpty
    }

    /// What the piece on `square` attacks that is worth attacking: the king, and pieces from a knight up. From a8 to
    /// h1.
    func forkTargets(from square: Square) -> [Square] {
        guard let side = self[square]?.side else { return [] }
        return Square.all.filter { target in
            guard let piece = self[target], piece.side != side, piece.kind == .king || piece.kind.value >= 3 else {
                return false
            }
            return attackers(of: target, by: side).contains(square)
        }
    }

    /// The first piece that the one on `square` pins to the king or to a queen worth more.
    func pinned(by square: Square) -> Square? {
        guard let pinner = self[square] else { return nil }
        let straight = [(1, 0), (-1, 0), (0, 1), (0, -1)]
        let diagonal = [(1, 1), (1, -1), (-1, 1), (-1, -1)]
        let directions =
            switch pinner.kind {
            case .queen: straight + diagonal
            case .rook: straight
            case .bishop: diagonal
            default: [(Int, Int)]()
            }
        for (file, rank) in directions {
            let line = (1..<8).lazy.compactMap { Square(file: square.file + file * $0, rank: square.rank + rank * $0) }
                .filter { self[$0] != nil }.prefix(2)
            guard let front = line.first, let behind = line.dropFirst().first, let piece = self[front],
                let target = self[behind], piece.side != pinner.side, target.side == piece.side
            else { continue }
            if target.kind == .king || (target.kind == .queen && piece.kind.value < PieceKind.queen.value) {
                return front
            }
        }
        return nil
    }

    /// The material a move wins once the exchange on its square is over: both sides take back with their cheapest piece
    /// and stop when it does not pay. Below zero the move gives material away. Nil: not legal.
    func exchangeGain(_ move: UCIMove) -> Int? {
        var chess = self
        guard let played = chess.play(move) else { return nil }
        let promotion = played.promotion.map { $0.value - 1 } ?? 0
        return (played.captured?.value ?? 0) + promotion - chess.bestExchange(on: played.to)
    }

    /// What the side to move wins by taking on `square`; 0 when it should not or cannot.
    mutating func bestExchange(on square: Square) -> Int {
        let captures = attackers(of: square, by: turn).flatMap { legalMoves(from: $0) }.filter {
            $0.to == square && $0.isCapture && !$0.isEnPassant && ($0.promotion ?? .queen) == .queen
        }
        // The first of the cheapest, as `min(by:)` takes it.
        guard let capture = captures.min(by: { $0.piece.value < $1.piece.value }), let captured = capture.captured
        else {
            return 0
        }
        _ = play(capture.squares)
        let reply = bestExchange(on: square)
        _ = undo()
        return max(0, captured.value + (capture.promotion == nil ? 0 : PieceKind.queen.value - 1) - reply)
    }
}
