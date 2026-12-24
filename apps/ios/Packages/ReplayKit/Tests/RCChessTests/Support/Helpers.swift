import Foundation
import RCTestSupport
import Testing

@testable import RCChess

/// Files that hold the reference answers of the web app.
enum Fixture {
    static let vectors = "docs/native/analysis/04-chess-vectors.json"

    /// Part of the golden vectors.
    static func vector<T: Decodable>(_ key: String, as type: T.Type = T.self) throws -> T {
        try part(of: vectors, key)
    }

    /// One top-level key of a JSON file.
    static func part<T: Decodable>(of path: String, _ key: String) throws -> T {
        let object = try JSONSerialization.jsonObject(with: RepoFiles.data(path)) as? [String: Any]
        let part = try #require(object?[key], "\(key) in \(path)")
        return try JSONDecoder().decode(
            T.self, from: JSONSerialization.data(withJSONObject: part, options: .fragmentsAllowed))
    }
}

func sq(_ name: String) -> Square {
    guard let square = Square(name) else { fatalError("\(name) is not a square") }
    return square
}

func game(_ fen: String = FEN.initial, _ sans: String = "") throws -> Chess {
    try ChessRules.replay(startFEN: fen, sans: ChessRules.splitMoves(sans)).chess
}

func uciLine(_ fen: String, _ sans: String) throws -> [String] {
    try ChessRules.replay(startFEN: fen, sans: ChessRules.splitMoves(sans)).moves.map(\.uci)
}

/// The move a text means in a game, without playing it.
func move(_ san: String, in chess: Chess) -> Move? {
    var chess = chess
    return chess.play(san: san)
}

/// Tags and mainline SAN of a simple PGN: no variations.
struct SimplePGN {
    var tags: [String: String] = [:]
    var sans: [String] = []

    init(_ text: String) {
        for match in text.matches(of: #/\[(\w+) "([^"]*)"\]/#) { tags[String(match.1)] = String(match.2) }
        var moves = text.replacing(#/^\[\w+ "[^"]*"\]$/#.anchorsMatchLineEndings(), with: "")
        moves = moves.replacing(#/\{[^}]*\}/#, with: " ")
        sans = moves.split(whereSeparator: \.isWhitespace).map(String.init).filter {
            !["1-0", "0-1", "1/2-1/2", "*"].contains($0) && $0.wholeMatch(of: #/\d+\.+/#) == nil
        }
    }

    var startFEN: String { tags["FEN"] ?? FEN.initial }
}
