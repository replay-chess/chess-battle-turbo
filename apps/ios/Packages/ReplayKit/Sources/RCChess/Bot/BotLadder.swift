/// One strength of the bot: how much the engine may search, and how often its answer is made worse on purpose.
public struct BotRung: Hashable, Sendable {
    public struct Weakening: Hashable, Sendable {
        /// Share of moves taken from the engine's 2nd to 4th line.
        public var alternativeShare: Double
        /// Such a line may lose at most this many centipawns, not included.
        public var maximumLoss: Int
        /// Share of moves picked from all legal moves.
        public var randomShare: Double

        public init(alternativeShare: Double, maximumLoss: Int, randomShare: Double) {
            self.alternativeShare = alternativeShare
            self.maximumLoss = maximumLoss
            self.randomShare = randomShare
        }
    }

    /// The strength on the screen: "Engine 1400".
    public var elo: Int
    public var nodes: UInt64
    public var lines: Int
    public var weakening: Weakening?

    public init(elo: Int, nodes: UInt64, lines: Int, weakening: Weakening?) {
        self.elo = elo
        self.nodes = nodes
        self.lines = lines
        self.weakening = weakening
    }
}

/// The bot's strengths with our own engine. Copied from `packages/native-engine/ladder/ladder-native.json`, where the
/// numbers are measured; a test compares the two. The table belongs to one version of the engine.
public enum BotLadder {
    /// The engine the numbers were measured with.
    public static let engineVersion = "chal-2.0.0-rc1"

    public static let rungs: [BotRung] = [
        rung(400, nodes: 400, alternative: 0.55, loss: 900, random: 0.45),
        rung(600, nodes: 400, alternative: 0.6, loss: 600, random: 0.32),
        rung(800, nodes: 400, alternative: 0.6, loss: 400, random: 0.22),
        rung(1000, nodes: 500, alternative: 0.6, loss: 300, random: 0.19),
        rung(1200, nodes: 600, alternative: 0.6, loss: 200, random: 0.11),
        rung(1400, nodes: 1100, alternative: 0.55, loss: 150, random: 0.05),
        rung(1600, nodes: 1800, alternative: 0.5, loss: 100, random: 0.02),
        rung(1800, nodes: 2300, alternative: 0.4, loss: 60, random: 0),
        rung(2000, nodes: 5200, alternative: 0.35, loss: 40, random: 0),
        rung(2200, nodes: 14000, alternative: 0.3, loss: 30, random: 0),
    ]

    private static func rung(_ elo: Int, nodes: UInt64, alternative: Double, loss: Int, random: Double) -> BotRung {
        BotRung(
            elo: elo, nodes: nodes, lines: 4,
            weakening: .init(alternativeShare: alternative, maximumLoss: loss, randomShare: random))
    }

    public static let strengths = 400...2200
    /// When neither the game nor the member says how strong.
    public static let fallbackElo = 1200

    /// The nearest rung; a tie goes to the weaker one.
    public static func rung(for elo: Int?) -> BotRung {
        let elo = elo ?? fallbackElo
        return rungs.min { abs($0.elo - elo) < abs($1.elo - elo) } ?? rungs[0]
    }

    /// The strength offered to a member with this rating: the nearest hundred within the ladder.
    public static func defaultElo(rating: Int?) -> Int {
        guard let rating else { return fallbackElo }
        let hundreds = Int((Double(rating) / 100 + 0.5).rounded(.down)) * 100
        return min(max(hundreds, strengths.lowerBound), strengths.upperBound)
    }
}

/// The bot's dice. The same game and ply always give the same numbers, on every platform.
struct BotDice {
    private var state: UInt32

    init(seed: UInt32) { state = seed }

    /// `ref` names the game, `ply` counts from the first move of the game the start position comes from.
    init(ref: String, ply: Int) {
        self.init(seed: BotDice.hash(ref) &+ UInt32(truncatingIfNeeded: ply))
    }

    /// 32-bit FNV-1a over UTF-16 units.
    static func hash(_ text: String) -> UInt32 {
        text.utf16.reduce(0x811c_9dc5) { ($0 ^ UInt32($1)) &* 0x0100_0193 }
    }

    /// mulberry32: the next number from 0 up to, not including, 1.
    mutating func next() -> Double {
        state &+= 0x6d2b_79f5
        var t = state
        t = (t ^ t >> 15) &* (t | 1)
        t ^= t &+ (t ^ t >> 7) &* (t | 61)
        return Double(t ^ t >> 14) / 4_294_967_296
    }

    mutating func pick<T>(_ items: [T]) -> T { items[Int((next() * Double(items.count)).rounded(.down))] }
}
