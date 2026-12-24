/// A legend lesson: a stretch of a real game with narration, and moves the member has to find.
public struct LessonScript: Hashable, Sendable {
    /// A move of the legend that the member has to find.
    public struct Checkpoint: Hashable, Sendable {
        public var prompt: String
        public var hint: String
        public var correctText: String
        public var badge: LessonBadge
        /// Other right moves, UCI. The legend's move is played all the same.
        public var alsoAccept: [String]

        public init(prompt: String, hint: String, correctText: String, badge: LessonBadge, alsoAccept: [String] = []) {
            self.prompt = prompt
            self.hint = hint
            self.correctText = correctText
            self.badge = badge
            self.alsoAccept = alsoAccept
        }
    }

    public struct Step: Hashable, Sendable {
        /// Counted from White's first move of the game, which is 1.
        public var ply: Int
        public var san: String
        public var uci: String
        /// The position after the move.
        public var fen: String
        public var narration: String?
        public var checkpoint: Checkpoint?

        public init(
            ply: Int, san: String, uci: String, fen: String, narration: String? = nil, checkpoint: Checkpoint? = nil
        ) {
            self.ply = ply
            self.san = san
            self.uci = uci
            self.fen = fen
            self.narration = narration
            self.checkpoint = checkpoint
        }
    }

    /// The legend's short name: "Morphy".
    public var legend: String
    public var legendSide: Side
    /// The steps are the plies after `startPly` up to `endPly`.
    public var startPly: Int
    public var endPly: Int
    public var startFEN: String
    public var steps: [Step]
    public var intro: String
    public var outro: String
    public var contentVersion: Int

    public init(
        legend: String, legendSide: Side, startPly: Int, endPly: Int, startFEN: String, steps: [Step], intro: String,
        outro: String, contentVersion: Int
    ) {
        self.legend = legend
        self.legendSide = legendSide
        self.startPly = startPly
        self.endPly = endPly
        self.startFEN = startFEN
        self.steps = steps
        self.intro = intro
        self.outro = outro
        self.contentVersion = contentVersion
    }

    public func step(_ ply: Int) -> Step? {
        let index = ply - startPly - 1
        if steps.indices.contains(index), steps[index].ply == ply { return steps[index] }
        return steps.first { $0.ply == ply }
    }

    /// The position after a ply.
    public func fen(at ply: Int) -> String { ply <= startPly ? startFEN : step(ply)?.fen ?? startFEN }

    /// The steps the member has to find, in order.
    public var checkpoints: [Step] { steps.filter { $0.checkpoint != nil }.sorted { $0.ply < $1.ply } }

    /// "Morphy's", "Carlos'"
    public var possessive: String { legend.lowercased().hasSuffix("s") ? "\(legend)'" : "\(legend)'s" }
}

/// The badge of a found move.
public enum LessonBadge: String, Hashable, Sendable {
    case best, brilliant
    case greatFind = "great_find"

    /// - Parameter wire: the server's name; an unknown one is `best`.
    public init(wire: String) { self = Self(rawValue: wire) ?? .best }

    /// "Best move"
    public var label: String {
        switch self {
        case .best: "Best move"
        case .brilliant: "Brilliant move"
        case .greatFind: "Great find"
        }
    }
}

/// How the member found one move of a lesson. The raw values are the server's.
public enum LessonResult: String, Codable, Hashable, Sendable {
    case firstTry = "first_try"
    case afterWrong = "after_wrong"
    case hint
    case shown
}

/// The results of a lesson run by ply.
public typealias LessonResults = [Int: LessonResult]

/// Stars and the closing sentence. The server counts the same way.
public enum LessonScore {
    public static let mostStars = 3

    /// Every move found with a hint or shown costs a star. Wrong tries cost nothing, and finishing earns one.
    public static func stars(_ results: LessonResults) -> Int {
        max(1, mostStars - count(.hint, in: results) - count(.shown, in: results))
    }

    static func count(_ result: LessonResult, in results: LessonResults) -> Int {
        results.values.count { $0 == result }
    }

    /// "2 of 3 stars"
    public static func label(_ stars: Int) -> String { "\(stars) of \(mostStars) stars" }

    /// "You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+."
    public static func sentence(_ results: LessonResults, script: LessonScript) -> String {
        let checkpoints = script.checkpoints
        func moves(_ result: LessonResult) -> [String] {
            checkpoints.filter { results[$0.ply] == result }.map { GameText.numbered($0.san, ply: $0.ply) }
        }
        let total = checkpoints.count
        let (hinted, shown, afterWrong) = (moves(.hint), moves(.shown), moves(.afterWrong))
        var text = "You found \(moves(.firstTry).count) of \(script.possessive) \(total) "
        text += "\(total == 1 ? "move" : "moves") on the first try"
        if !afterWrong.isEmpty {
            text += " and \(GameText.list(afterWrong)) after \(afterWrong.count == 1 ? "a wrong try" : "wrong tries")"
            if !hinted.isEmpty { text += "," }
        }
        if hinted.count == 1 {
            text += " and used one hint on \(hinted[0])"
        } else if !hinted.isEmpty {
            text += " and used \(hinted.count) hints"
        }
        if !shown.isEmpty { text += "; the coach showed you \(GameText.list(shown))" }
        return text + (afterWrong.isEmpty ? "." : ". Wrong tries don't cost a star.")
    }
}
