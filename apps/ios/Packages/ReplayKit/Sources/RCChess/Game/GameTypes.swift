/// Whole milliseconds: a duration, or a time since 1970. The wire uses the same numbers.
public typealias Milliseconds = Int

/// How a game ended. The raw values are the wire's.
public enum EndMethod: String, Codable, CaseIterable, Hashable, Sendable {
    case checkmate
    case resignation
    case timeout
    /// Out of time, but the other side cannot mate: a draw.
    case timeoutVsInsufficient = "timeout_vs_insufficient"
    case stalemate
    case threefold
    case fiftyMove = "fifty_move"
    case insufficientMaterial = "insufficient_material"
    case agreement
    case abandoned
    case aborted

    /// Can be seen on the board, without knowing what the players did.
    public var isOnBoard: Bool {
        switch self {
        case .checkmate, .stalemate, .insufficientMaterial, .threefold, .fiftyMove: true
        default: false
        }
    }
}

/// Both clocks as they were at `at`; since then the side in `run` counts down.
public struct Clocks: Hashable, Sendable {
    public var white: Milliseconds
    public var black: Milliseconds
    /// The side whose clock runs, or nil while both stand still.
    public var run: Side?
    /// Milliseconds since 1970 on the server's clock (this device's clock in a bot game).
    public var at: Milliseconds

    public init(white: Milliseconds, black: Milliseconds, run: Side? = nil, at: Milliseconds) {
        self.white = white
        self.black = black
        self.run = run
        self.at = at
    }

    public subscript(side: Side) -> Milliseconds {
        get { side == .white ? white : black }
        set { if side == .white { white = newValue } else { black = newValue } }
    }
}

/// `{"w": 600000, "b": 600000, "run": "w", "at": 1700000000000}`. Fractions are rounded.
extension Clocks: Codable {
    private enum CodingKeys: String, CodingKey { case w, b, run, at }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        func milliseconds(_ key: CodingKeys) throws -> Milliseconds {
            Milliseconds(try container.decode(Double.self, forKey: key).rounded())
        }
        self.init(
            white: try milliseconds(.w), black: try milliseconds(.b),
            run: try container.decodeIfPresent(Side.self, forKey: .run), at: try milliseconds(.at))
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(white, forKey: .w)
        try container.encode(black, forKey: .b)
        try container.encode(run, forKey: .run)
        try container.encode(at, forKey: .at)
    }
}
