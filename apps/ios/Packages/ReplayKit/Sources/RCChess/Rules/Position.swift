// The board, move generation and make/unmake in this file, and SAN in Chess.swift, are a port of chess.js 1.4.0
// (https://github.com/jhlywa/chess.js). The server and the web app run chess.js, so moves, their order and the
// position keys must stay equal to it. chess.js carries this licence:
//
// Copyright (c) 2025, Jeff Hlywa (jhlywa@gmail.com)
// All rights reserved.
//
// Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
// following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
//    disclaimer.
// 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the
//    following disclaimer in the documentation and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
// INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
// DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
// SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
// WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

/// A move of the generator, in board coordinates.
struct RawMove: Equatable {
    static let capture: UInt8 = 1
    static let bigPawn: UInt8 = 2
    static let enPassant: UInt8 = 4
    static let kingside: UInt8 = 8
    static let queenside: UInt8 = 16

    var from: UInt8
    var to: UInt8
    /// Piece kind codes; 0 = none.
    var piece: UInt8
    var captured: UInt8 = 0
    var promotion: UInt8 = 0
    var flags: UInt8 = 0
}

/// What a move destroys and undo needs.
struct Undo {
    var move: RawMove
    var kings: (Int16, Int16)
    var castling: UInt8
    var enPassant: Int16
    var halfmoves: Int
    var fullmoves: Int
}

/// What threefold repetition compares: pieces, side to move, castling rights and the en passant file. As in chess.js
/// the file counts when an enemy pawn stands beside the pawn that moved two squares, even if it is pinned.
struct PositionKey: Hashable {
    var rows: (UInt64, UInt64, UInt64, UInt64) = (0, 0, 0, 0)
    var rest: UInt16 = 0

    static func == (a: PositionKey, b: PositionKey) -> Bool {
        a.rows.0 == b.rows.0 && a.rows.1 == b.rows.1 && a.rows.2 == b.rows.2 && a.rows.3 == b.rows.3
            && a.rest == b.rest
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(rows.0)
        hasher.combine(rows.1)
        hasher.combine(rows.2)
        hasher.combine(rows.3)
        hasher.combine(rest)
    }
}

/// A 0x88 board (a8 = 0, one row = 16) with side to move, rights and counters.
struct Position {
    /// A cell is 0, or a kind code (1 to 6) plus the side's bit.
    static let white: UInt8 = 0
    static let black: UInt8 = 8
    static let kindMask: UInt8 = 7
    static let whiteKingside: UInt8 = 1
    static let whiteQueenside: UInt8 = 2
    static let blackKingside: UInt8 = 4
    static let blackQueenside: UInt8 = 8
    static let noSquare: Int16 = -1

    static let pawn: UInt8 = 1
    static let knight: UInt8 = 2
    static let bishop: UInt8 = 3
    static let rook: UInt8 = 4
    static let queen: UInt8 = 5
    static let king: UInt8 = 6

    /// Castling is generated from the king's square, wherever that is (chess.js does not check). With rights that do
    /// not belong to the position, the squares beside the king can lie outside the board: a row of padding on both
    /// ends keeps them readable, and they are always empty.
    private static let padding = 16

    private var cells = ContiguousArray<UInt8>(repeating: 0, count: 128 + 2 * Position.padding)
    /// `white` or `black`.
    var turn = Position.white
    /// White's and Black's king square.
    var kings: (Int16, Int16) = (Position.noSquare, Position.noSquare)
    var castling: UInt8 = 0
    var enPassant = Position.noSquare
    var halfmoves = 0
    var fullmoves = 1

    subscript(square: Int) -> UInt8 {
        get { cells[square &+ Position.padding] }
        set { cells[square &+ Position.padding] = newValue }
    }

    static func board(_ square: Square) -> Int { (square.index >> 3) << 4 | (square.index & 7) }
    static func square(_ board: UInt8) -> Square { Square(index: Int(board >> 4) << 3 | Int(board & 7)) }
    static func bit(_ side: Side) -> UInt8 { side == .white ? white : black }
    static func side(_ bit: UInt8) -> Side { bit == white ? .white : .black }

    func kingSquare(_ side: UInt8) -> Int { Int(side == Position.white ? kings.0 : kings.1) }

    // MARK: Attacks

    private static let knightSteps = [-18, -33, -31, -14, 18, 33, 31, 14]
    private static let kingSteps = [-17, -16, -15, 1, 17, 16, 15, -1]
    private static let bishopSteps = [-17, -15, 17, 15]
    private static let rookSteps = [-16, 1, 16, -1]

    /// Hands the cells to `body` so that 0x88 square 0 is index 0.
    @inline(__always)
    private func withBoard<T>(_ body: (UnsafePointer<UInt8>) -> T) -> T {
        cells.withUnsafeBufferPointer { body($0.baseAddress! + Position.padding) }
    }

    /// True when a piece of `side` attacks `square`, which must be on the board.
    func isAttacked(_ square: Int, by side: UInt8) -> Bool {
        withBoard { board in
            // White pawns move towards row 0, so one that attacks this square stands a row below it.
            let row = square &+ (side == Position.white ? 16 : -16)
            if (row &- 1) & 0x88 == 0, board[row &- 1] == side | Position.pawn { return true }
            if (row &+ 1) & 0x88 == 0, board[row &+ 1] == side | Position.pawn { return true }
            for step in Position.knightSteps {
                let from = square &+ step
                if from & 0x88 == 0, board[from] == side | Position.knight { return true }
            }
            return Position.slides(board, square, Position.rookSteps, side, Position.rook)
                || Position.slides(board, square, Position.bishopSteps, side, Position.bishop)
        }
    }

    /// True when `side`'s slider, queen or (next to the square) king stands first on one of the lines.
    @inline(__always)
    private static func slides(
        _ board: UnsafePointer<UInt8>, _ square: Int, _ steps: [Int], _ side: UInt8, _ slider: UInt8
    ) -> Bool {
        for step in steps {
            var from = square &+ step
            if from & 0x88 == 0, board[from] == side | king { return true }
            while from & 0x88 == 0 {
                let cell = board[from]
                if cell != 0 {
                    if cell == side | slider || cell == side | queen { return true }
                    break
                }
                from &+= step
            }
        }
        return false
    }

    func isKingAttacked(_ side: UInt8) -> Bool {
        let king = kingSquare(side)
        return king >= 0 && isAttacked(king, by: side ^ Position.black)
    }

    /// The squares from which `side` attacks `square`, in reading order (a8 first).
    func attackers(of square: Int, by side: UInt8) -> [Int] {
        withBoard { board in
            var found: [Int] = []
            let pawnRow = square &+ (side == Position.white ? 16 : -16)
            for from in [pawnRow &- 1, pawnRow &+ 1]
            where from & 0x88 == 0 && board[from] == side | Position.pawn { found.append(from) }
            for step in Position.knightSteps {
                let from = square &+ step
                if from & 0x88 == 0, board[from] == side | Position.knight { found.append(from) }
            }
            for step in Position.kingSteps {
                let straight = abs(step) == 1 || abs(step) == 16
                var from = square &+ step
                if from & 0x88 == 0, board[from] == side | Position.king { found.append(from) }
                while from & 0x88 == 0 {
                    let cell = board[from]
                    if cell != 0 {
                        if cell == side | Position.queen
                            || cell == side | (straight ? Position.rook : Position.bishop)
                        {
                            found.append(from)
                        }
                        break
                    }
                    from &+= step
                }
            }
            return found.sorted()
        }
    }

    // MARK: Moves

    /// Moves that follow the pieces' patterns, also those that leave the king attacked. Only the piece on `only`, or
    /// only pieces of `kind`, when given. The order is chess.js's: by square from a8, then by the piece's steps, then
    /// castling; promotions as knight, bishop, rook, queen.
    func pseudoLegalMoves(from only: Int? = nil, kind: UInt8? = nil) -> [RawMove] {
        var moves: [RawMove] = []
        moves.reserveCapacity(48)
        let us = turn
        let them = us ^ Position.black
        withBoard { board in
            var from = only ?? 0
            let last = only ?? 119
            while from <= last {
                if from & 0x88 != 0 {
                    from &+= 8
                    continue
                }
                defer { from &+= 1 }
                let cell = board[from]
                guard cell != 0, cell & Position.black == us else { continue }
                let piece = cell & Position.kindMask
                if let kind, kind != piece { continue }
                if piece == Position.pawn {
                    let forward = us == Position.white ? -16 : 16
                    var to = from &+ forward
                    if to & 0x88 == 0, board[to] == 0 {
                        Position.add(&moves, from, to, piece)
                        to &+= forward
                        if from >> 4 == (us == Position.white ? 6 : 1), board[to] == 0 {
                            Position.add(&moves, from, to, piece, flags: RawMove.bigPawn)
                        }
                    }
                    let captures = us == Position.white ? (-17, -15) : (17, 15)
                    for to in [from &+ captures.0, from &+ captures.1] where to & 0x88 == 0 {
                        let target = board[to]
                        if target != 0, target & Position.black == them {
                            Position.add(
                                &moves, from, to, piece, captured: target & Position.kindMask, flags: RawMove.capture)
                        } else if to == Int(enPassant) {
                            Position.add(
                                &moves, from, to, piece, captured: Position.pawn, flags: RawMove.enPassant)
                        }
                    }
                    continue
                }
                let steps =
                    switch piece {
                    case Position.knight: Position.knightSteps
                    case Position.bishop: Position.bishopSteps
                    case Position.rook: Position.rookSteps
                    default: Position.kingSteps
                    }
                let slides = piece != Position.knight && piece != Position.king
                for step in steps {
                    var to = from &+ step
                    while to & 0x88 == 0 {
                        let target = board[to]
                        if target == 0 {
                            Position.add(&moves, from, to, piece)
                        } else {
                            if target & Position.black == them {
                                Position.add(
                                    &moves, from, to, piece, captured: target & Position.kindMask,
                                    flags: RawMove.capture)
                            }
                            break
                        }
                        if !slides { break }
                        to &+= step
                    }
                }
            }
        }
        let king = kingSquare(us)
        if castling != 0, king >= 0, kind == nil || kind == Position.king, only == nil || only == king {
            addCastling(&moves, king: king, us: us, them: them)
        }
        return moves
    }

    private func addCastling(_ moves: inout [RawMove], king: Int, us: UInt8, them: UInt8) {
        let isWhite = us == Position.white
        if castling & (isWhite ? Position.whiteKingside : Position.blackKingside) != 0, (king + 2) & 0x88 == 0,
            self[king + 1] == 0, self[king + 2] == 0, !isAttacked(king, by: them), !isAttacked(king + 1, by: them),
            !isAttacked(king + 2, by: them)
        {
            Position.add(&moves, king, king + 2, Position.king, flags: RawMove.kingside)
        }
        if castling & (isWhite ? Position.whiteQueenside : Position.blackQueenside) != 0, (king - 2) & 0x88 == 0,
            self[king - 1] == 0, self[king - 2] == 0, self[king - 3] == 0, !isAttacked(king, by: them),
            !isAttacked(king - 1, by: them), !isAttacked(king - 2, by: them)
        {
            Position.add(&moves, king, king - 2, Position.king, flags: RawMove.queenside)
        }
    }

    @inline(__always)
    private static func add(
        _ moves: inout [RawMove], _ from: Int, _ to: Int, _ piece: UInt8, captured: UInt8 = 0, flags: UInt8 = 0
    ) {
        var move = RawMove(
            from: UInt8(truncatingIfNeeded: from), to: UInt8(truncatingIfNeeded: to), piece: piece,
            captured: captured, flags: flags)
        let row = to >> 4
        guard piece == pawn, row == 0 || row == 7 else { return moves.append(move) }
        for promotion in knight...queen {
            move.promotion = promotion
            moves.append(move)
        }
    }

    /// The moves that do not leave the mover's king attacked, in the same order.
    mutating func legalMoves(from only: Int? = nil, kind: UInt8? = nil) -> [RawMove] {
        var moves = pseudoLegalMoves(from: only, kind: kind)
        moves.removeAll { !isLegal($0) }
        return moves
    }

    /// Enough for mate and stalemate.
    mutating func hasLegalMove() -> Bool {
        for move in pseudoLegalMoves() where isLegal(move) { return true }
        return false
    }

    /// Whether a pseudo-legal move keeps the king safe.
    @inline(__always)
    private mutating func isLegal(_ move: RawMove) -> Bool {
        let us = turn
        let undo = make(move)
        let attacked = isKingAttacked(us)
        unmake(undo)
        return !attacked
    }

    mutating func make(_ move: RawMove) -> Undo {
        let undo = Undo(
            move: move, kings: kings, castling: castling, enPassant: enPassant, halfmoves: halfmoves,
            fullmoves: fullmoves)
        let us = turn
        let them = us ^ Position.black
        let from = Int(move.from)
        let to = Int(move.to)
        self[to] = move.promotion != 0 ? us | move.promotion : self[from]
        self[from] = 0
        if move.flags & RawMove.enPassant != 0 { self[us == Position.white ? to + 16 : to - 16] = 0 }
        if move.piece == Position.king {
            if us == Position.white { kings.0 = Int16(to) } else { kings.1 = Int16(to) }
            if move.flags & RawMove.kingside != 0 {
                movePiece(from: to + 1, to: to - 1)
            } else if move.flags & RawMove.queenside != 0 {
                movePiece(from: to - 2, to: to + 1)
            }
            castling &= us == Position.white ? ~3 : ~12
        }
        if castling != 0 {
            // A rook that leaves its corner, or is captured on it, takes that right with it.
            castling &= ~(Position.cornerRight(from, us) | Position.cornerRight(to, them))
        }
        enPassant = Position.noSquare
        if move.flags & RawMove.bigPawn != 0 {
            let pawn = them | Position.pawn
            if ((to - 1) & 0x88 == 0 && self[to - 1] == pawn) || ((to + 1) & 0x88 == 0 && self[to + 1] == pawn) {
                enPassant = Int16(us == Position.white ? to + 16 : to - 16)
            }
        }
        let resets = move.piece == Position.pawn || move.flags & (RawMove.capture | RawMove.enPassant) != 0
        halfmoves = resets ? 0 : halfmoves + 1
        if us == Position.black { fullmoves += 1 }
        turn = them
        return undo
    }

    mutating func unmake(_ undo: Undo) {
        let move = undo.move
        turn ^= Position.black
        kings = undo.kings
        castling = undo.castling
        enPassant = undo.enPassant
        halfmoves = undo.halfmoves
        fullmoves = undo.fullmoves
        let us = turn
        let them = us ^ Position.black
        let from = Int(move.from)
        let to = Int(move.to)
        if move.flags & RawMove.kingside != 0 {
            movePiece(from: to - 1, to: to + 1)
        } else if move.flags & RawMove.queenside != 0 {
            movePiece(from: to + 1, to: to - 2)
        }
        self[from] = us | move.piece
        self[to] = 0
        if move.flags & RawMove.enPassant != 0 {
            self[us == Position.white ? to + 16 : to - 16] = them | Position.pawn
        } else if move.captured != 0 {
            self[to] = them | move.captured
        }
    }

    private mutating func movePiece(from: Int, to: Int) {
        self[to] = self[from]
        self[from] = 0
    }

    /// The castling right that belongs to `side`'s rook on a corner square.
    private static func cornerRight(_ square: Int, _ side: UInt8) -> UInt8 {
        switch (square, side) {
        case (112, white): whiteQueenside
        case (119, white): whiteKingside
        case (0, black): blackQueenside
        case (7, black): blackKingside
        default: 0
        }
    }

    // MARK: Counting

    /// Number of move sequences of `depth` plies: the usual test of a move generator.
    mutating func perft(_ depth: Int) -> Int {
        guard depth > 0 else { return 1 }
        let us = turn
        var nodes = 0
        for move in pseudoLegalMoves() {
            let undo = make(move)
            if !isKingAttacked(us) { nodes += depth > 1 ? perft(depth - 1) : 1 }
            unmake(undo)
        }
        return nodes
    }

    var key: PositionKey {
        withBoard { board in
            var key = PositionKey()
            func pair(_ row: Int) -> UInt64 {
                var bits: UInt64 = 0
                for square in row..<(row + 8) { bits = bits << 4 | UInt64(board[square]) }
                for square in (row + 16)..<(row + 24) { bits = bits << 4 | UInt64(board[square]) }
                return bits
            }
            key.rows = (pair(0), pair(32), pair(64), pair(96))
            let file = enPassant == Position.noSquare ? 8 : UInt16(enPassant & 7)
            key.rest = UInt16(turn) << 5 | UInt16(castling) << 4 | file
            return key
        }
    }
}
