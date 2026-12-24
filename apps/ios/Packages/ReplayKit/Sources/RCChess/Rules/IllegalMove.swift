/// Why a move is not legal, in the words of the web app.
public struct IllegalMove: Hashable, Sendable {
    public enum Reason: String, CaseIterable, Hashable, Sendable {
        case notYourTurn = "not_your_turn"
        case opponentPiece = "opponent_piece"
        case ownPieceOnTarget = "own_piece_on_target"
        case patternKnight = "pattern_knight"
        case patternBishop = "pattern_bishop"
        case patternRook = "pattern_rook"
        case patternQueen = "pattern_queen"
        case patternKing = "pattern_king"
        case patternPawn = "pattern_pawn"
        case blocked
        case inCheck = "in_check"
        case pinned
        case exposesKing = "exposes_king"
        case castleOutOfCheck = "castle_out_of_check"
        case castleThroughCheck = "castle_through_check"
        case castleKingMoved = "castle_king_moved"
        case castleRookMoved = "castle_rook_moved"
        case castleBlocked = "castle_blocked"
        case enPassant = "en_passant"
        case fallback
    }

    public var reason: Reason
    /// "the knight on d7 blocks the d-file."
    public var text: String
    /// "That move isn’t legal: the knight on d7 blocks the d-file."
    public var toast: String { "That move isn’t legal: \(text)" }

    init(_ reason: Reason, _ text: String) {
        self.reason = reason
        self.text = text
    }

    /// The first reason that applies, or nil when the move is legal.
    ///
    /// - Parameters:
    ///   - mover: the side trying to move; the side to move when nil.
    ///   - names: what to call White and Black.
    public static func explain(
        _ chess: Chess, from: Square, to: Square, mover: Side? = nil,
        names: (white: String, black: String) = ("White", "Black")
    ) -> IllegalMove? {
        let mover = mover ?? chess.turn
        let opponent = mover == .white ? names.black : names.white
        let wentBack = IllegalMove(.fallback, "the piece went back.")

        guard mover == chess.turn else { return IllegalMove(.notYourTurn, "it’s \(opponent)’s move.") }
        guard let piece = chess[from] else { return wentBack }
        guard piece.side == mover else { return IllegalMove(.opponentPiece, "that’s \(opponent)’s piece.") }
        guard from != to else { return wentBack }
        if chess.destinations(from: from).contains(to) { return nil }
        let target = chess[to]
        if let target, target.side == mover {
            return IllegalMove(.ownPieceOnTarget, "your \(target.kind.name) is already on \(to).")
        }
        if let reason = shapeProblem(chess, piece, from, to, target: target) { return reason }

        // The move fits the piece and the way is free, so it fails on the king's safety.
        if chess.isCheck { return IllegalMove(.inCheck, "your king is in check.") }
        if piece.kind != .king, isPinned(chess, from, mover) {
            return IllegalMove(.pinned, "the \(piece.kind.name) on \(from) is pinned to your king.")
        }
        return IllegalMove(.exposesKing, "that would leave your king in check.")
    }

    /// What is wrong with the shape of the move: the piece's pattern, a blocked line, castling.
    private static func shapeProblem(
        _ chess: Chess, _ piece: Piece, _ from: Square, _ to: Square, target: Piece?
    ) -> IllegalMove? {
        let files = to.file - from.file
        let ranks = to.rank - from.rank
        let isStraight = files == 0 || ranks == 0
        let isDiagonal = abs(files) == abs(ranks)
        switch piece.kind {
        case .knight:
            if abs(files * ranks) != 2 { return pattern(.knight) }
        case .bishop:
            return isDiagonal ? blocked(chess, from, to) : pattern(.bishop)
        case .rook:
            return isStraight ? blocked(chess, from, to) : pattern(.rook)
        case .queen:
            return isStraight || isDiagonal ? blocked(chess, from, to) : pattern(.queen)
        case .king:
            let home = Square(file: 4, rank: piece.side == .white ? 0 : 7)
            if from == home, ranks == 0, abs(files) == 2 {
                return castlingProblem(chess, piece.side, kingside: files > 0)
            }
            if abs(files) > 1 || abs(ranks) > 1 { return pattern(.king) }
        case .pawn:
            return pawnProblem(chess, piece.side, from, to, target: target)
        }
        return nil
    }

    private static func pawnProblem(
        _ chess: Chess, _ side: Side, _ from: Square, _ to: Square, target: Piece?
    ) -> IllegalMove? {
        let forward = side == .white ? 1 : -1
        let files = to.file - from.file
        let ranks = to.rank - from.rank
        if files == 0, ranks == forward { return target == nil ? nil : pattern(.pawn) }
        if files == 0, ranks == 2 * forward, from.rank == (side == .white ? 1 : 6) {
            if let square = from.offset(files: 0, ranks: forward), let blocker = chess[square] {
                return IllegalMove(
                    .blocked, "the \(blocker.kind.name) on \(square) blocks the \(from.fileLetter)-file.")
            }
            return target == nil ? nil : pattern(.pawn)
        }
        guard abs(files) == 1, ranks == forward else { return pattern(.pawn) }
        guard target == nil, to != chess.enPassantSquare else { return nil }
        if let beside = Square(file: to.file, rank: from.rank).flatMap({ chess[$0] }),
            beside == Piece(side.opposite, .pawn)
        {
            return IllegalMove(.enPassant, "en passant is only possible right after the pawn moves two squares.")
        }
        return pattern(.pawn)
    }

    private static func pattern(_ kind: PieceKind) -> IllegalMove {
        switch kind {
        case .knight: IllegalMove(.patternKnight, "a knight moves in an L shape.")
        case .bishop: IllegalMove(.patternBishop, "a bishop moves diagonally.")
        case .rook: IllegalMove(.patternRook, "a rook moves along ranks and files.")
        case .queen: IllegalMove(.patternQueen, "a queen moves along ranks, files and diagonals.")
        case .king: IllegalMove(.patternKing, "the king moves one square at a time.")
        case .pawn: IllegalMove(.patternPawn, "a pawn moves straight ahead and captures diagonally.")
        }
    }

    /// The first piece between the two squares.
    private static func blocked(_ chess: Chess, _ from: Square, _ to: Square) -> IllegalMove? {
        let files = to.file - from.file
        let ranks = to.rank - from.rank
        for step in 1..<max(abs(files), abs(ranks), 1) {
            guard let square = from.offset(files: files.signum() * step, ranks: ranks.signum() * step),
                let blocker = chess[square]
            else { continue }
            let ordinals = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"]
            let line = files == 0 ? "\(from.fileLetter)-file" : ranks == 0 ? "\(ordinals[from.rank]) rank" : "diagonal"
            return IllegalMove(.blocked, "the \(blocker.kind.name) on \(square) blocks the \(line).")
        }
        return nil
    }

    private static func castlingProblem(_ chess: Chess, _ side: Side, kingside: Bool) -> IllegalMove {
        let rights = chess.castlingRights(side)
        guard rights.kingside || rights.queenside else {
            return IllegalMove(.castleKingMoved, "your king has already moved.")
        }
        guard kingside ? rights.kingside : rights.queenside else {
            return IllegalMove(.castleRookMoved, "that rook has already moved.")
        }
        let rank = side == .white ? 0 : 7
        if (kingside ? [5, 6] : [1, 2, 3]).contains(where: { Square(file: $0, rank: rank).flatMap { chess[$0] } != nil }
        ) {
            return IllegalMove(.castleBlocked, "there are pieces between your king and rook.")
        }
        if chess.isCheck { return IllegalMove(.castleOutOfCheck, "you can’t castle out of check.") }
        if let crossed = Square(file: kingside ? 5 : 3, rank: rank), chess.isAttacked(crossed, by: side.opposite) {
            return IllegalMove(.castleThroughCheck, "you can’t castle through check.")
        }
        return IllegalMove(.exposesKing, "that would leave your king in check.")
    }

    private static func isPinned(_ chess: Chess, _ square: Square, _ side: Side) -> Bool {
        guard let king = chess.king(side) else { return false }
        return chess.removing(square).isAttacked(king, by: side.opposite)
    }
}
