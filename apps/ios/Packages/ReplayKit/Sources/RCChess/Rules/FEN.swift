/// A FEN that chess.js would refuse, with its message.
public struct FENError: Error, Hashable, Sendable {
    public let message: String
}

/// Reading a FEN without building a game. All functions follow the web's helpers of the same name.
public enum FEN {
    public static let initial = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

    /// True for a complete, valid FEN: all six fields, one king each, no pawns on the last ranks.
    public static func isValid(_ fen: String) -> Bool { (try? validate(fen)) != nil }

    /// Nil when valid; else chess.js's message.
    public static func problem(_ fen: String) -> String? {
        do {
            try validate(fen)
            return nil
        } catch { return error.message }
    }

    public static func sideToMove(_ fen: String) -> Side { fields(fen).dropFirst().first == "b" ? .black : .white }

    /// The move number, at least 1.
    public static func fullmove(_ fen: String) -> Int {
        let fields = fields(fen)
        guard fields.count > 5, let n = leadingInteger(fields[5]), n > 0 else { return 1 }
        return n
    }

    /// Plies played before this position in the game it belongs to: 0 for the initial position.
    public static func startPly(_ fen: String) -> Int {
        2 * (fullmove(fen) - 1) + (sideToMove(fen) == .black ? 1 : 0)
    }

    public static func isInitial(_ fen: String) -> Bool { trimmed(fen) == initial }

    /// The first four fields: pieces, side to move, castling, en passant. Two positions with equal keys are the same
    /// position for hints and openings.
    public static func positionKey(_ fen: String) -> String { fields(fen).prefix(4).joined(separator: " ") }

    /// The pieces, without any check of the position.
    public static func pieces(_ fen: String) -> [Square: Piece] {
        var pieces: [Square: Piece] = [:]
        guard let placement = fields(fen).first else { return pieces }
        for (row, line) in placement.split(separator: "/", omittingEmptySubsequences: false).prefix(8).enumerated() {
            var file = 0
            for character in line {
                if let digit = character.wholeNumberValue, character.isASCII {
                    file += digit
                } else {
                    if let piece = Piece(fenLetter: character), let square = Square(file: file, rank: 7 - row) {
                        pieces[square] = piece
                    }
                    file += 1
                }
            }
        }
        return pieces
    }

    // MARK: Validation

    static func validate(_ fen: String) throws(FENError) {
        try validate(tokens(fen))
    }

    /// The checks and messages of chess.js's `validateFen`, in its order.
    static func validate(_ tokens: [Substring]) throws(FENError) {
        func fail(_ message: String) -> FENError { FENError(message: "Invalid FEN: " + message) }
        guard tokens.count == 6 else { throw fail("must contain six space-delimited fields") }
        guard let move = leadingInteger(tokens[5]), move > 0 else {
            throw fail("move number must be a positive integer")
        }
        guard let half = leadingInteger(tokens[4]), half >= 0 else {
            throw fail("half move counter number must be a non-negative integer")
        }
        let enPassant = Array(tokens[3].utf8)
        let isSquare = enPassant.count == 2 && (97...104).contains(enPassant[0]) && [51, 54].contains(enPassant[1])
        guard tokens[3] == "-" || isSquare else { throw fail("en-passant square is invalid") }
        guard tokens[2].allSatisfy({ "kKqQ-".contains($0) }) else { throw fail("castling availability is invalid") }
        guard tokens[1] == "w" || tokens[1] == "b" else { throw fail("side-to-move is invalid") }

        let rows = tokens[0].split(separator: "/", omittingEmptySubsequences: false)
        guard rows.count == 8 else { throw fail("piece data does not contain 8 '/'-delimited rows") }
        for row in rows {
            var width = 0
            var afterDigit = false
            for character in row {
                if character.isASCII, let digit = character.wholeNumberValue {
                    guard !afterDigit else { throw fail("piece data is invalid (consecutive number)") }
                    width += digit
                    afterDigit = true
                } else {
                    guard Piece(fenLetter: character) != nil else {
                        throw fail("piece data is invalid (invalid piece)")
                    }
                    width += 1
                    afterDigit = false
                }
            }
            guard width == 8 else { throw fail("piece data is invalid (too many squares in rank)") }
        }
        if isSquare, (enPassant[1] == 51 && tokens[1] == "w") || (enPassant[1] == 54 && tokens[1] == "b") {
            throw fail("illegal en-passant square")
        }
        for (letter, name) in [("K", "white"), ("k", "black")] as [(Character, String)] {
            let kings = tokens[0].count { $0 == letter }
            guard kings > 0 else { throw fail("missing \(name) king") }
            guard kings == 1 else { throw fail("too many \(name) kings") }
        }
        if (rows[0] + rows[7]).contains(where: { $0 == "P" || $0 == "p" }) {
            throw fail("some pawns are on the edge rows")
        }
    }

    // MARK: Pieces of JavaScript

    /// `fen.split(/\s+/)`: leading or trailing white space gives an empty first or last token.
    static func tokens(_ fen: String) -> [Substring] {
        var tokens: [Substring] = []
        var start = fen.startIndex
        var index = fen.startIndex
        while index < fen.endIndex {
            guard isSpace(fen[index]) else {
                index = fen.index(after: index)
                continue
            }
            tokens.append(fen[start..<index])
            while index < fen.endIndex, isSpace(fen[index]) { index = fen.index(after: index) }
            start = index
        }
        tokens.append(fen[start...])
        return tokens
    }

    /// `fen.split(" ")`.
    static func fields(_ fen: String) -> [Substring] { fen.split(separator: " ", omittingEmptySubsequences: false) }

    static func trimmed(_ text: some StringProtocol) -> Substring {
        var text = Substring(text)
        while let first = text.first, isSpace(first) { text.removeFirst() }
        while let last = text.last, isSpace(last) { text.removeLast() }
        return text
    }

    private static func isSpace(_ character: Character) -> Bool { character.isWhitespace }

    /// `parseInt(text, 10)`: a sign and the digits at the start. Nil when there are none.
    static func leadingInteger(_ text: some StringProtocol) -> Int? {
        var bytes = text.utf8.makeIterator()
        var next = bytes.next()
        let negative = next == 45
        if next == 45 || next == 43 { next = bytes.next() }
        var value: Int?
        while let digit = next, (48...57).contains(digit) {
            let (scaled, overflow) = (value ?? 0).multipliedReportingOverflow(by: 10)
            guard !overflow, scaled < Int.max - 9 else { return negative ? Int.min : Int.max / 4 }
            value = scaled + Int(digit - 48)
            next = bytes.next()
        }
        return value.map { negative ? -$0 : $0 }
    }
}
