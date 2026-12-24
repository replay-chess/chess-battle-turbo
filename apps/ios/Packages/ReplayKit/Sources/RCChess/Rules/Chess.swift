// Port of the `Chess` class of chess.js 1.4.0, Copyright (c) 2025, Jeff Hlywa. Licence: see Position.swift.

/// A legal move of a position.
public struct Move: Hashable, Sendable {
    public enum Castling: Hashable, Sendable { case kingside, queenside }

    public let side: Side
    public let piece: PieceKind
    public let from: Square
    public let to: Square
    /// The captured piece; a pawn for en passant.
    public let captured: PieceKind?
    public let promotion: PieceKind?
    public let castling: Castling?
    public let isEnPassant: Bool
    /// Standard algebraic notation with check marks: "Nbxd7+", "O-O", "e8=Q#".
    public let san: String

    public var isCapture: Bool { captured != nil }
    public var squares: UCIMove { UCIMove(from: from, to: to, promotion: promotion) }
    public var uci: String { squares.uci }
}

/// One game: a start position and the moves played from it. It answers as chess.js does on the server and on the web.
///
/// Build it by playing the moves from the start position, never from a later FEN: repetition needs the history.
public struct Chess: Sendable {
    private var position = Position()
    private var undos: [Undo] = []
    /// How often each position was reached.
    private var seen: [PositionKey: Int] = [:]
    private var keys: [PositionKey] = []

    /// The normal start position.
    public init() {
        do { try self.init(fen: FEN.initial) } catch { preconditionFailure(error.message) }
    }

    /// Accepts what chess.js accepts: missing last fields are filled in ("… w" gets "- - 0 1").
    public init(fen: String) throws(FENError) {
        var tokens = FEN.tokens(fen)
        if (2..<6).contains(tokens.count) { tokens += ["-", "-", "0", "1"].suffix(6 - tokens.count) }
        try FEN.validate(tokens)
        var square = 0
        for character in tokens[0] {
            if character == "/" {
                square += 8
            } else if let digit = character.wholeNumberValue {
                square += digit
            } else if let piece = Piece(fenLetter: character) {
                position[square] = Position.bit(piece.side) | piece.kind.code
                if piece.kind == .king {
                    if piece.side == .white {
                        position.kings.0 = Int16(square)
                    } else {
                        position.kings.1 = Int16(square)
                    }
                }
                square += 1
            }
        }
        position.turn = tokens[1] == "b" ? Position.black : Position.white
        if tokens[2].contains("K") { position.castling |= Position.whiteKingside }
        if tokens[2].contains("Q") { position.castling |= Position.whiteQueenside }
        if tokens[2].contains("k") { position.castling |= Position.blackKingside }
        if tokens[2].contains("q") { position.castling |= Position.blackQueenside }
        position.enPassant = Square(tokens[3]).map { Int16(Position.board($0)) } ?? Position.noSquare
        position.halfmoves = FEN.leadingInteger(tokens[4]) ?? 0
        position.fullmoves = FEN.leadingInteger(tokens[5]) ?? 1
        count()
    }

    // MARK: The position

    public var turn: Side { Position.side(position.turn) }
    public var fullmoves: Int { position.fullmoves }
    /// Plies since the last capture or pawn move.
    public var halfmoves: Int { position.halfmoves }
    /// Plies played on this value.
    public var ply: Int { undos.count }

    public subscript(square: Square) -> Piece? { piece(position[Position.board(square)]) }

    public var pieces: [Square: Piece] {
        var pieces: [Square: Piece] = [:]
        for square in Square.all { pieces[square] = self[square] }
        return pieces
    }

    public func king(_ side: Side) -> Square? {
        let king = position.kingSquare(Position.bit(side))
        return king < 0 ? nil : Position.square(UInt8(king))
    }

    /// Squares from which `side` attacks `square`, a8 first. Pinned pieces count.
    public func attackers(of square: Square, by side: Side) -> [Square] {
        position.attackers(of: Position.board(square), by: Position.bit(side)).map { Position.square(UInt8($0)) }
    }

    public func isAttacked(_ square: Square, by side: Side) -> Bool {
        position.isAttacked(Position.board(square), by: Position.bit(side))
    }

    /// The rights that are left, not whether castling is legal now.
    public func castlingRights(_ side: Side) -> (kingside: Bool, queenside: Bool) {
        let shift = side == .white ? 0 : 2
        return (position.castling >> shift & 1 != 0, position.castling >> shift & 2 != 0)
    }

    /// The en passant square is given only when a pawn can legally capture there.
    public var fen: String { fen(enPassant: legalEnPassantSquare()) }

    /// The square behind a pawn that just moved two squares, even when nothing can capture there legally.
    public var enPassantSquare: Square? {
        position.enPassant == Position.noSquare ? nil : Position.square(UInt8(position.enPassant))
    }

    private func fen(enPassant: Square?) -> String {
        var fen = ""
        fen.reserveCapacity(80)
        for row in 0..<8 {
            if row > 0 { fen.append("/") }
            var empty = 0
            for file in 0..<8 {
                guard let piece = piece(position[row * 16 + file]) else {
                    empty += 1
                    continue
                }
                if empty > 0 { fen.append(String(empty)) }
                empty = 0
                fen.append(piece.fenLetter)
            }
            if empty > 0 { fen.append(String(empty)) }
        }
        fen.append(position.turn == Position.white ? " w " : " b ")
        let rights = zip(
            [Position.whiteKingside, Position.whiteQueenside, Position.blackKingside, Position.blackQueenside], "KQkq")
        let castling = String(rights.filter { position.castling & $0.0 != 0 }.map(\.1))
        fen.append(castling.isEmpty ? "-" : castling)
        fen.append(" \(enPassant?.name ?? "-") \(position.halfmoves) \(position.fullmoves)")
        return fen
    }

    private func legalEnPassantSquare() -> Square? {
        guard position.enPassant != Position.noSquare else { return nil }
        let target = Int(position.enPassant)
        let us = position.turn
        let row = target + (us == Position.white ? 16 : -16)
        var probe = position
        for from in [row + 1, row - 1] where from & 0x88 == 0 && position[from] == us | Position.pawn {
            let undo = probe.make(
                RawMove(
                    from: UInt8(from), to: UInt8(target), piece: Position.pawn, captured: Position.pawn,
                    flags: RawMove.enPassant))
            let legal = !probe.isKingAttacked(us)
            probe.unmake(undo)
            if legal { return Position.square(UInt8(target)) }
        }
        return nil
    }

    private func piece(_ cell: UInt8) -> Piece? {
        cell == 0 ? nil : Piece(Position.side(cell & Position.black), PieceKind(code: cell & Position.kindMask))
    }

    // MARK: How it stands

    public var isCheck: Bool { position.isKingAttacked(position.turn) }
    public var isCheckmate: Bool { isCheck && !hasLegalMove }
    public var isStalemate: Bool { !isCheck && !hasLegalMove }
    public var hasLegalMove: Bool {
        var probe = position
        return probe.hasLegalMove()
    }

    /// The same position (pieces, side to move, castling, en passant) three times on this value.
    public var isThreefoldRepetition: Bool { seen[position.key, default: 0] >= 3 }
    /// A hundred plies without a capture or a pawn move.
    public var isFiftyMoves: Bool { position.halfmoves >= 100 }

    /// Two kings; or with one knight or one bishop; or with any number of bishops on squares of one colour.
    public var isInsufficientMaterial: Bool {
        var pieces = 0
        var minors = 0
        var lightBishops = 0
        var darkBishops = 0
        for square in Square.all {
            let cell = position[Position.board(square)]
            guard cell != 0 else { continue }
            pieces += 1
            switch cell & Position.kindMask {
            case Position.knight: minors += 1
            case Position.bishop:
                minors += 1
                if square.isLight { lightBishops += 1 } else { darkBishops += 1 }
            default: break
            }
        }
        if pieces == 2 || (pieces == 3 && minors == 1) { return true }
        return pieces == lightBishops + darkBishops + 2 && (lightBishops == 0 || darkBishops == 0)
    }

    public var isDraw: Bool { isFiftyMoves || isStalemate || isInsufficientMaterial || isThreefoldRepetition }
    public var isGameOver: Bool { isCheckmate || isDraw }

    // MARK: Moves

    /// Every legal move, in chess.js's order: by square from a8 to h1, castling last.
    public var legalMoves: [Move] { legalMoves(from: nil) }

    public func legalMoves(from square: Square) -> [Move] { legalMoves(from: Optional(square)) }

    private func legalMoves(from square: Square?) -> [Move] {
        var probe = position
        let all = probe.legalMoves()
        let from = square.map(Position.board)
        return all.filter { from == nil || Int($0.from) == from }.map { probe.describe($0, among: all) }
    }

    /// Every legal move as from, to and promotion, in the same order. Much cheaper than `legalMoves`, which has names.
    public var legalUCIMoves: [UCIMove] {
        var probe = position
        return probe.legalMoves().map { UCIMove($0) }
    }

    /// Where the piece on `square` may go, for the board's dots. A promotion square is given once.
    public func destinations(from square: Square) -> [Square] {
        var probe = position
        var squares: [Square] = []
        for move in probe.legalMoves(from: Position.board(square)) {
            let to = Position.square(move.to)
            if !squares.contains(to) { squares.append(to) }
        }
        return squares
    }

    /// Plays a move given by its squares. Nil, with nothing changed, when it is not legal. A promotion needs its piece;
    /// a promotion piece on any other move is ignored.
    @discardableResult
    public mutating func play(_ move: UCIMove) -> Move? {
        let from = UInt8(Position.board(move.from))
        let to = UInt8(Position.board(move.to))
        let all = position.legalMoves()
        guard
            let found = all.first(where: {
                $0.from == from && $0.to == to && ($0.promotion == 0 || $0.promotion == move.promotion?.code)
            })
        else { return nil }
        return play(found, among: all)
    }

    /// "e2e4", "e7e8q". Nil when it is not legal or not a move.
    @discardableResult
    public mutating func play(uci: some StringProtocol) -> Move? { UCIMove(uci).flatMap { play($0) } }

    /// "Nf3". Also takes the looser forms chess.js takes: "0-0", "Ng1f3", "e7-e8Q", a missing "x", "Nf3!?".
    @discardableResult
    public mutating func play(san: String) -> Move? {
        guard let found = position.find(san: san) else { return nil }
        return play(found, among: position.legalMoves())
    }

    private mutating func play(_ move: RawMove, among all: [RawMove]) -> Move {
        let described = position.describe(move, among: all)
        undos.append(position.make(move))
        count()
        return described
    }

    private mutating func count() {
        let key = position.key
        keys.append(key)
        seen[key, default: 0] += 1
    }

    /// Takes back the last move. Nil at the start.
    @discardableResult
    public mutating func undo() -> Move? {
        guard let undo = undos.popLast() else { return nil }
        let key = keys.removeLast()
        seen[key] = seen[key].flatMap { $0 > 1 ? $0 - 1 : nil }
        position.unmake(undo)
        return position.describe(undo.move, among: position.legalMoves())
    }

    /// True when some legal move of the side to move mates.
    public var hasMateInOne: Bool {
        var probe = position
        for move in probe.legalMoves() {
            let undo = probe.make(move)
            let mate = probe.isKingAttacked(probe.turn) && !probe.hasLegalMove()
            probe.unmake(undo)
            if mate { return true }
        }
        return false
    }

    /// Number of move sequences of `depth` plies.
    public func perft(_ depth: Int) -> Int {
        var probe = position
        return probe.perft(depth)
    }

    /// The same position without the piece on `square`, to see what it was protecting. Castling rights that lose their
    /// king or rook go with it, and en passant is forgotten.
    public func removing(_ square: Square) -> Chess {
        var copy = self
        copy.position[Position.board(square)] = 0
        for side in Side.allCases where king(side) == square {
            if side == .white {
                copy.position.kings.0 = Position.noSquare
            } else {
                copy.position.kings.1 = Position.noSquare
            }
        }
        copy.position.keepRightsInPlace()
        copy.position.enPassant = Position.noSquare
        return copy
    }
}

extension UCIMove {
    init(_ move: RawMove) {
        self.init(
            from: Position.square(move.from), to: Position.square(move.to),
            promotion: move.promotion == 0 ? nil : PieceKind(code: move.promotion))
    }
}

extension Position {
    fileprivate mutating func keepRightsInPlace() {
        for (side, king, queenside, kingside) in [
            (Position.white, 116, 112, 119), (Position.black, 4, 0, 7),
        ] {
            let kingside = (kingside, side == Position.white ? Position.whiteKingside : Position.blackKingside)
            let queenside = (queenside, side == Position.white ? Position.whiteQueenside : Position.blackQueenside)
            for (corner, right) in [kingside, queenside]
            where self[king] != side | Position.king || self[corner] != side | Position.rook { castling &= ~right }
        }
    }

    // MARK: SAN

    /// The move with its name. `all` are the legal moves, which decide how much of the from-square is written.
    fileprivate mutating func describe(_ move: RawMove, among all: [RawMove]) -> Move {
        Move(
            side: Position.side(turn), piece: PieceKind(code: move.piece), from: Position.square(move.from),
            to: Position.square(move.to), captured: move.captured == 0 ? nil : PieceKind(code: move.captured),
            promotion: move.promotion == 0 ? nil : PieceKind(code: move.promotion),
            castling: move.flags & RawMove.kingside != 0
                ? .kingside : move.flags & RawMove.queenside != 0 ? .queenside : nil,
            isEnPassant: move.flags & RawMove.enPassant != 0, san: san(move, among: all))
    }

    fileprivate mutating func san(_ move: RawMove, among all: [RawMove]) -> String {
        var san = ""
        if move.flags & RawMove.kingside != 0 {
            san = "O-O"
        } else if move.flags & RawMove.queenside != 0 {
            san = "O-O-O"
        } else {
            let from = Position.square(move.from)
            let isPawn = move.piece == Position.pawn
            if !isPawn { san = PieceKind(code: move.piece).letter + disambiguator(move, among: all) }
            if move.captured != 0 {
                if isPawn { san += from.fileLetter }
                san += "x"
            }
            san += Position.square(move.to).name
            if move.promotion != 0 { san += "=" + PieceKind(code: move.promotion).letter }
        }
        let undo = make(move)
        if isKingAttacked(turn) { san += hasLegalMove() ? "+" : "#" }
        unmake(undo)
        return san
    }

    /// File, else rank, else the whole square, when another piece of the same kind can go to the same square.
    private func disambiguator(_ move: RawMove, among all: [RawMove]) -> String {
        var ambiguous = false
        var sameRank = false
        var sameFile = false
        for other in all where other.piece == move.piece && other.from != move.from && other.to == move.to {
            ambiguous = true
            if other.from >> 4 == move.from >> 4 { sameRank = true }
            if other.from & 15 == move.from & 15 { sameFile = true }
        }
        guard ambiguous else { return "" }
        let from = Position.square(move.from)
        if sameRank && sameFile { return from.name }
        return sameFile ? String(from.rank + 1) : from.fileLetter
    }

    /// The move a SAN means here, first by the strict rules, then by chess.js's permissive ones.
    fileprivate mutating func find(san: String) -> RawMove? {
        var clean = Position.stripped(san)
        if clean == "0-0" { clean = "O-O" }
        if clean == "0-0-0" { clean = "O-O-O" }
        guard clean != "--" else { return nil }  // chess.js's null move: no game has one

        let kind = Position.impliedKind(clean)
        let candidates = kind == .unknown ? [] : legalMoves(kind: kind.code)
        for move in candidates where clean == Position.stripped(self.san(move, among: candidates)) { return move }

        guard let loose = LooseSAN(clean), loose.piece != nil || kind != .unknown else { return nil }
        let moves = legalMoves(kind: loose.piece ?? kind.code)
        for move in moves {
            guard !loose.from.isEmpty else {
                let name = Position.stripped(self.san(move, among: moves))
                if clean == name.withoutFirst("x") ?? name { return move }
                continue
            }
            let from = Position.square(move.from)
            if loose.from == from.name || loose.from == from.fileLetter || loose.from == String(from.rank + 1),
                loose.to == Position.square(move.to).name, loose.piece == nil || loose.piece == move.piece,
                loose.promotion == nil || loose.promotion == move.promotion
            {
                return move
            }
        }
        return nil
    }

    /// Without the first "=" and without the marks at the end.
    private static func stripped(_ san: String) -> String {
        var san = san.withoutFirst("=") ?? san
        while san.last == "?" || san.last == "!" { san.removeLast() }
        if san.last == "+" || san.last == "#" { san.removeLast() }
        return san
    }

    private enum ImpliedKind: Equatable {
        case any
        case kind(UInt8)
        case unknown

        var code: UInt8? { if case .kind(let code) = self { code } else { nil } }
    }

    /// The piece a text names by its first letter. A text that starts with a file is a pawn's, unless it holds two
    /// squares ("b1c3").
    private static func impliedKind(_ san: String) -> ImpliedKind {
        guard let first = san.first else { return .any }
        if first.isASCII, ("a"..."h").contains(first) {
            let bytes = Array(san.utf8)
            let squares = bytes.indices.dropLast().filter {
                (97...104).contains(bytes[$0]) && (48...57).contains(bytes[$0 + 1])
            }
            if let a = squares.first, let b = squares.last, b >= a + 2 { return .any }
            return .kind(pawn)
        }
        let lower = first.lowercased()
        if lower == "o" { return .kind(king) }
        return PieceKind(rawValue: lower).map { .kind($0.code) } ?? .unknown
    }
}

extension String {
    /// Nil when `character` is not in the text.
    fileprivate func withoutFirst(_ character: Character) -> String? {
        guard let index = firstIndex(of: character) else { return nil }
        var copy = self
        copy.remove(at: index)
        return copy
    }
}

/// What the permissive patterns of chess.js read from a move: "Pe2-e4", "Rc1c4", "Qf3xf7", "f7f8q", "Nge7".
private struct LooseSAN {
    var piece: UInt8?
    /// A square, a file, a rank, or nothing.
    var from: String
    var to: String
    var promotion: UInt8?

    init?(_ text: String) {
        let bytes = Array(text.utf8)
        guard let match = LooseSAN.match(bytes, wholeSquare: true) ?? LooseSAN.match(bytes, wholeSquare: false) else {
            return nil
        }
        self = match
    }

    private init(piece: UInt8?, from: String, to: String, promotion: UInt8?) {
        self.piece = piece
        self.from = from
        self.to = to
        self.promotion = promotion
    }

    private static func match(_ bytes: [UInt8], wholeSquare: Bool) -> LooseSAN? {
        func at(_ index: Int) -> UInt8 { index < bytes.count ? bytes[index] : 0 }
        func isFile(_ index: Int) -> Bool { (97...104).contains(at(index)) }
        func isRank(_ index: Int) -> Bool { (49...56).contains(at(index)) }
        func kind(_ index: Int, _ letters: String) -> UInt8? {
            let character = Character(UnicodeScalar(at(index)))
            guard letters.contains(character) else { return nil }
            return PieceKind(rawValue: character.lowercased())?.code
        }
        for start in 0..<max(1, bytes.count) {
            let piece = kind(start, "pnbrqkPNBRQK")
            for (piece, afterPiece) in piece == nil ? [(nil, start)] : [(piece, start + 1), (nil, start)] {
                // The from-part, longest first, as the pattern's backtracking tries it.
                var lengths: [Int] = []
                if isFile(afterPiece), isRank(afterPiece + 1) { lengths.append(2) }
                if !wholeSquare {
                    if isFile(afterPiece) || isRank(afterPiece) { lengths.append(1) }
                    lengths.append(0)
                }
                for length in lengths {
                    var index = afterPiece + length
                    if at(index) == UInt8(ascii: "x") { index += 1 }
                    if at(index) == UInt8(ascii: "-") { index += 1 }
                    guard isFile(index), isRank(index + 1) else { continue }
                    return LooseSAN(
                        piece: piece, from: String(decoding: bytes[afterPiece..<(afterPiece + length)], as: UTF8.self),
                        to: String(decoding: bytes[index...(index + 1)], as: UTF8.self),
                        promotion: kind(index + 2, "qrbnQRBN"))
                }
            }
        }
        return nil
    }
}
