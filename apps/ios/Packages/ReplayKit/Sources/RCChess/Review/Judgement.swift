import Foundation

/// The grade of a move. The raw value is its place in the server's table.
public enum Judgement: Int, CaseIterable, Hashable, Sendable {
    case brilliant = 1
    case great, best, excellent, good, book, forced, interesting, inaccuracy, mistake, miss, blunder

    /// The characters of `analysis.j`; the first stands for "not graded".
    private static let characters = Array(".BGbEgkFNIMSX")

    /// Nil for "." and for unknown characters.
    public init?(character: Character) {
        guard let index = Self.characters.firstIndex(of: character) else { return nil }
        self.init(rawValue: index)
    }

    public var character: Character { Self.characters[rawValue] }

    /// - Parameter key: the server's name: "brilliant".
    public init?(key: String) {
        guard let judgement = Self.allCases.first(where: { $0.key == key }) else { return nil }
        self = judgement
    }

    public var key: String { String(describing: self) }
    /// "Brilliant"
    public var label: String { key.prefix(1).uppercased() + key.dropFirst() }
}

/// A stored engine score, from White's side: centipawns, or a mate.
public struct Evaluation: RawRepresentable, Hashable, Sendable {
    /// Below 29 000 in size: centipawns. From there on: 30 000 minus the moves to mate, with the winner's sign.
    public let rawValue: Int

    public init(rawValue: Int) { self.rawValue = rawValue }

    private static let mate = 30_000
    private static let firstMate = 29_000

    /// Moves to mate; 0: the side to move is mated. Nil for centipawns.
    public var movesToMate: Int? { abs(rawValue) >= Self.firstMate ? Self.mate - abs(rawValue) : nil }

    /// The same score from another side.
    public func seen(by side: Side) -> Evaluation { side == .white ? self : Evaluation(rawValue: -rawValue) }

    /// Chance to win in percent, from 2.46 to 97.54.
    public var winPercent: Double {
        let centipawns = movesToMate == nil ? min(max(rawValue, -1_000), 1_000) : rawValue.signum() * 1_000
        return 50 + 50 * (2 / (1 + exp(-0.00368208 * Double(centipawns))) - 1)
    }

    /// White's part of the evaluation bar, 0 to 100, with one decimal.
    public var whiteShare: Double { (winPercent * 10).rounded(.toNearestOrAwayFromZero) / 10 }

    /// "+0.4", "−1.3", "M3", "−M3", from the viewer's side.
    public func text(for viewer: Side) -> String {
        let score = seen(by: viewer).rawValue
        if let movesToMate { return "\(score > 0 ? "" : "−")M\(movesToMate)" }
        return "\(score >= 0 ? "+" : "−")\(Self.pawns(abs(score)))"
    }

    /// One decimal, as JavaScript's `toFixed(1)` rounds: the exact value of the floating-point number counts, so 0.15
    /// is "0.1" and 0.45 is "0.5".
    private static func pawns(_ centipawns: Int) -> String {
        let below = centipawns / 10
        let isUpperHalf = (-Double(2 * below + 1)).addingProduct(Double(centipawns) / 100, 20) >= 0
        let tenths = below + (isUpperHalf ? 1 : 0)
        return "\(tenths / 10).\(tenths % 10)"
    }

    /// "White is winning", "About level", "Checkmate"
    public var words: String {
        if movesToMate == 0 { return "Checkmate" }
        return switch rawValue {
        case 251...: "White is winning"
        case 81...: "White is better"
        case ..<(-250): "Black is winning"
        case ..<(-80): "Black is better"
        default: "About level"
        }
    }
}
