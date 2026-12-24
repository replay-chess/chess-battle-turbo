/// A player's colour. The raw value is the letter used on the wire and in FEN.
public enum Side: String, Codable, CaseIterable, Hashable, Sendable {
    case white = "w"
    case black = "b"

    public var opposite: Side { self == .white ? .black : .white }
    /// "White" or "Black".
    public var name: String { self == .white ? "White" : "Black" }
}

/// The raw value is the lower-case FEN letter.
public enum PieceKind: String, Codable, CaseIterable, Hashable, Sendable {
    case pawn = "p"
    case knight = "n"
    case bishop = "b"
    case rook = "r"
    case queen = "q"
    case king = "k"

    /// "knight", for sentences.
    public var name: String {
        switch self {
        case .pawn: "pawn"
        case .knight: "knight"
        case .bishop: "bishop"
        case .rook: "rook"
        case .queen: "queen"
        case .king: "king"
        }
    }

    /// The letter of algebraic notation: "N"; empty for a pawn.
    public var letter: String { self == .pawn ? "" : rawValue.uppercased() }

    /// Material value: 1, 3, 3, 5, 9 and 0 for the king.
    public var value: Int {
        switch self {
        case .pawn: 1
        case .knight, .bishop: 3
        case .rook: 5
        case .queen: 9
        case .king: 0
        }
    }

    /// 1 to 6 in chess.js's order; the board stores it.
    var code: UInt8 {
        switch self {
        case .pawn: 1
        case .knight: 2
        case .bishop: 3
        case .rook: 4
        case .queen: 5
        case .king: 6
        }
    }

    init(code: UInt8) {
        switch code {
        case 1: self = .pawn
        case 2: self = .knight
        case 3: self = .bishop
        case 4: self = .rook
        case 5: self = .queen
        default: self = .king
        }
    }
}

public struct Piece: Hashable, Codable, Sendable {
    public var side: Side
    public var kind: PieceKind

    public init(_ side: Side, _ kind: PieceKind) {
        self.side = side
        self.kind = kind
    }

    /// "N" for a white knight, "n" for a black one.
    public var fenLetter: Character {
        Character(side == .white ? kind.rawValue.uppercased() : kind.rawValue)
    }

    public init?(fenLetter: Character) {
        let lower = fenLetter.lowercased()
        guard fenLetter.isASCII, let kind = PieceKind(rawValue: lower) else { return nil }
        self.init(String(fenLetter) == lower ? .black : .white, kind)
    }
}

/// One of the 64 squares, numbered in reading order from White's side: a8 = 0, h8 = 7, a1 = 56, h1 = 63.
public struct Square: Hashable, Comparable, Sendable {
    /// 0 to 63, a8 first.
    public let index: Int

    /// `index` must be 0 to 63.
    public init(index: Int) {
        precondition((0..<64).contains(index), "square index out of range")
        self.index = index
    }

    /// `file` and `rank` count from 0 (a = 0, first rank = 0). Nil outside the board.
    public init?(file: Int, rank: Int) {
        guard (0..<8).contains(file), (0..<8).contains(rank) else { return nil }
        index = (7 - rank) * 8 + file
    }

    /// "e4". Nil for anything else.
    public init?(_ name: some StringProtocol) {
        var bytes = name.utf8.makeIterator()
        guard let file = bytes.next(), let rank = bytes.next(), bytes.next() == nil else { return nil }
        self.init(ascii: file, rank)
    }

    init?(ascii file: UInt8, _ rank: UInt8) {
        guard (97...104).contains(file), (49...56).contains(rank) else { return nil }
        index = Int(56 - rank) * 8 + Int(file - 97)
    }

    /// 0 = a, 7 = h.
    public var file: Int { index & 7 }
    /// 0 = first rank, 7 = eighth rank.
    public var rank: Int { 7 - (index >> 3) }
    /// "e4".
    public var name: String {
        String(decoding: [UInt8(97 + file), UInt8(49 + rank)], as: UTF8.self)
    }
    /// "a" to "h".
    public var fileLetter: String { String(name.prefix(1)) }
    public var isLight: Bool { ((index >> 3) + (index & 7)) % 2 == 0 }

    /// The square `files` to the right and `ranks` up, from White's side.
    public func offset(files: Int, ranks: Int) -> Square? { Square(file: file + files, rank: rank + ranks) }

    public static func < (a: Square, b: Square) -> Bool { a.index < b.index }

    /// a8, b8 … h1.
    public static let all: [Square] = (0..<64).map { Square(index: $0) }
}

extension Square: CustomStringConvertible {
    public var description: String { name }
}

/// A square is its name ("e4") in JSON.
extension Square: Codable {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        let name = try container.decode(String.self)
        guard let square = Square(name) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "\(name) is not a square")
        }
        self = square
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(name)
    }
}

/// From, to and promotion piece: "e2e4", "e7e8q". It says nothing about legality.
public struct UCIMove: Hashable, Sendable {
    public var from: Square
    public var to: Square
    /// Queen, rook, bishop or knight.
    public var promotion: PieceKind?

    public init(from: Square, to: Square, promotion: PieceKind? = nil) {
        self.from = from
        self.to = to
        self.promotion = promotion
    }

    /// Nil for anything that is not four or five characters of the form "e7e8q".
    public init?(_ uci: some StringProtocol) {
        let bytes = Array(uci.utf8)
        guard bytes.count == 4 || bytes.count == 5,
            let from = Square(ascii: bytes[0], bytes[1]),
            let to = Square(ascii: bytes[2], bytes[3])
        else { return nil }
        self.init(from: from, to: to)
        if bytes.count == 5 {
            guard let kind = PieceKind(rawValue: String(UnicodeScalar(bytes[4]))), kind != .pawn, kind != .king else {
                return nil
            }
            promotion = kind
        }
    }

    public var uci: String { from.name + to.name + (promotion?.rawValue ?? "") }
}
