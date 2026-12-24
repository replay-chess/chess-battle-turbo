/// Rules around a game that is stored as a start FEN and a list of UCI moves (the wire and the journal form).
public enum ChessRules {
    // MARK: Move lists

    /// "e2e4 e7e5" as a list; "" is no moves.
    public static func splitMoves(_ moves: String) -> [String] {
        moves.split(whereSeparator: \.isWhitespace).map(String.init)
    }

    public static func joinMoves(_ moves: [String]) -> String { moves.joined(separator: " ") }

    public enum ReplayError: Error, Hashable, Sendable {
        case badFEN(String)
        /// `index` counts from 0.
        case illegalMove(index: Int, uci: String)
    }

    public struct Replay: Sendable {
        /// The game after the last move, with its whole history.
        public var chess: Chess
        public var moves: [Move]
        public var sans: [String] { moves.map(\.san) }
    }

    /// Plays UCI moves from a start position.
    public static func replay(startFEN: String, moves: [String]) throws(ReplayError) -> Replay {
        var chess = try start(startFEN)
        var played: [Move] = []
        for (index, uci) in moves.enumerated() {
            guard let move = chess.play(uci: uci) else { throw .illegalMove(index: index, uci: uci) }
            played.append(move)
        }
        return Replay(chess: chess, moves: played)
    }

    /// Plays SAN moves from a start position.
    public static func replay(startFEN: String, sans: [String]) throws(ReplayError) -> Replay {
        var chess = try start(startFEN)
        var played: [Move] = []
        for (index, san) in sans.enumerated() {
            guard let move = chess.play(san: san) else { throw .illegalMove(index: index, uci: san) }
            played.append(move)
        }
        return Replay(chess: chess, moves: played)
    }

    private static func start(_ fen: String) throws(ReplayError) -> Chess {
        do { return try Chess(fen: fen) } catch { throw .badFEN(error.message) }
    }

    public static func fen(after moves: [String], from startFEN: String) throws(ReplayError) -> String {
        try replay(startFEN: startFEN, moves: moves).chess.fen
    }

    // MARK: The end on the board

    public struct BoardEnd: Hashable, Sendable {
        public var method: EndMethod
        /// Nil for a draw.
        public var winner: Side?

        public init(_ method: EndMethod, winner: Side? = nil) {
            self.method = method
            self.winner = winner
        }
    }

    /// The end the position forces, tested in the order the server uses: mate, stalemate, insufficient material,
    /// threefold repetition, fifty moves. `chess` must hold the whole game, or repetition is missed.
    public static func boardEnd(_ chess: Chess) -> BoardEnd? {
        if !chess.hasLegalMove {
            return chess.isCheck ? BoardEnd(.checkmate, winner: chess.turn.opposite) : BoardEnd(.stalemate)
        }
        if chess.isInsufficientMaterial { return BoardEnd(.insufficientMaterial) }
        if chess.isThreefoldRepetition { return BoardEnd(.threefold) }
        if chess.isFiftyMoves { return BoardEnd(.fiftyMove) }
        return nil
    }

    // MARK: Material

    /// Counts of each kind except kings.
    public static func pieceCounts(_ fen: String) -> [Side: [PieceKind: Int]] {
        var counts: [Side: [PieceKind: Int]] = [.white: [:], .black: [:]]
        for piece in FEN.pieces(fen).values where piece.kind != .king {
            counts[piece.side, default: [:]][piece.kind, default: 0] += 1
        }
        return counts
    }

    /// Whether `side` has enough to win when the other side's time runs out: more than a king with one knight or
    /// bishop.
    public static func canWinOnTime(_ fen: String, side: Side) -> Bool {
        let counts = pieceCounts(fen)[side] ?? [:]
        if [.pawn, .rook, .queen].contains(where: { counts[$0, default: 0] > 0 }) { return true }
        return counts[.knight, default: 0] + counts[.bishop, default: 0] >= 2
    }

    /// The end when `side` runs out of time.
    public static func timeoutEnd(_ fen: String, flagged side: Side) -> BoardEnd {
        canWinOnTime(fen, side: side.opposite)
            ? BoardEnd(.timeout, winner: side.opposite) : BoardEnd(.timeoutVsInsufficient)
    }

    public struct Material: Hashable, Sendable {
        public var white: Int
        public var black: Int
        /// The side with more, or nil.
        public var ahead: Side? { white == black ? nil : white > black ? .white : .black }
        public var difference: Int { abs(white - black) }

        /// "+4 material" for the side that is ahead, else "".
        public func label(for side: Side) -> String { ahead == side ? "+\(difference) material" : "" }
    }

    public static func material(_ fen: String) -> Material {
        var material = Material(white: 0, black: 0)
        for piece in FEN.pieces(fen).values {
            if piece.side == .white { material.white += piece.kind.value } else { material.black += piece.kind.value }
        }
        return material
    }

    // MARK: Moving pieces on a board view

    /// True when a pawn on `from` reaches the last rank on `to`: the promotion picker must open.
    public static func isPromotion(_ fen: String, from: Square, to: Square) -> Bool {
        guard let piece = FEN.pieces(fen)[from], piece.kind == .pawn else { return false }
        return to.rank == (piece.side == .white ? 7 : 0)
    }

    /// Squares each piece of `side` may be premoved to: everything its pattern reaches on an empty board, because the
    /// position can change before the premove is played. Castling while the right exists.
    public static func premoveDestinations(_ fen: String, side: Side) -> [Square: [Square]] {
        let castling = FEN.fields(fen).dropFirst(2).first ?? "-"
        var destinations: [Square: [Square]] = [:]
        for (square, piece) in FEN.pieces(fen) where piece.side == side {
            var targets: [Square] = []
            func add(_ files: Int, _ ranks: Int) {
                if let target = square.offset(files: files, ranks: ranks) { targets.append(target) }
            }
            func addLines(_ steps: [(Int, Int)]) {
                for (files, ranks) in steps { for n in 1..<8 { add(files * n, ranks * n) } }
            }
            switch piece.kind {
            case .knight:
                for (files, ranks) in [(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)] {
                    add(files, ranks)
                }
            case .king:
                for (files, ranks) in [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)] {
                    add(files, ranks)
                }
                if square == Square(file: 4, rank: side == .white ? 0 : 7) {
                    if castling.contains(side == .white ? "K" : "k") { add(2, 0) }
                    if castling.contains(side == .white ? "Q" : "q") { add(-2, 0) }
                }
            case .pawn:
                let forward = side == .white ? 1 : -1
                add(0, forward)
                if square.rank == (side == .white ? 1 : 6) { add(0, 2 * forward) }
                add(-1, forward)
                add(1, forward)
            case .rook: addLines(straight)
            case .bishop: addLines(diagonal)
            case .queen: addLines(straight + diagonal)
            }
            if !targets.isEmpty { destinations[square] = targets }
        }
        return destinations
    }

    private static let straight = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    private static let diagonal = [(1, 1), (1, -1), (-1, 1), (-1, -1)]

    public static func isPremove(_ move: UCIMove, in fen: String, side: Side) -> Bool {
        premoveDestinations(fen, side: side)[move.from]?.contains(move.to) ?? false
    }
}
