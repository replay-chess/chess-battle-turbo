/// The engine's part of a review as the server packs it. It grows while the analysis runs.
public struct GameGrades: Hashable, Sendable {
    public var gradedPlies: Int
    public var totalPlies: Int
    /// Stored scores of the positions, from White's side.
    public var evals: [Int]
    /// The best move before each ply, UCI with spaces between; "-": unknown.
    public var best: String
    /// One character for each ply.
    public var judgements: String

    public init(gradedPlies: Int, totalPlies: Int, evals: [Int], best: String, judgements: String) {
        self.gradedPlies = gradedPlies
        self.totalPlies = totalPlies
        self.evals = evals
        self.best = best
        self.judgements = judgements
    }

    /// Nil until the ply is graded.
    public func judgement(of ply: Int) -> Judgement? {
        guard ply >= 0, ply < gradedPlies else { return nil }
        return judgements.dropFirst(ply).first.flatMap(Judgement.init(character:))
    }

    /// The score of position `position`; 0 is the start.
    public func evaluation(at position: Int) -> Evaluation? {
        guard position >= 0, position <= gradedPlies, position < evals.count else { return nil }
        return Evaluation(rawValue: evals[position])
    }

    /// The engine's move instead of a ply, UCI.
    public func bestMove(before ply: Int) -> String? {
        guard ply >= 0, ply < gradedPlies else { return nil }
        let moves = best.split(separator: " ")
        return moves.indices.contains(ply) && moves[ply] != "-" ? String(moves[ply]) : nil
    }

    // MARK: Live updates

    /// One `analysis:progress` message: the values from ply `from` on.
    public struct Update: Hashable, Sendable {
        public var from: Int
        public var gradedPlies: Int
        public var totalPlies: Int
        public var evals: [Int]
        public var best: String
        public var judgements: String

        public init(from: Int, gradedPlies: Int, totalPlies: Int, evals: [Int], best: String, judgements: String) {
            self.from = from
            self.gradedPlies = gradedPlies
            self.totalPlies = totalPlies
            self.evals = evals
            self.best = best
            self.judgements = judgements
        }
    }

    public enum Merged: Hashable, Sendable {
        /// The analysis runs, whatever the status was before; an earlier failure or place in the queue is over.
        case updated(GameGrades)
        /// Nothing new.
        case stale
        /// Moves are missing in between: load the review again.
        case gap
    }

    /// Only for a review that is queued, running or failed. A finished one is loaded again instead.
    public func merging(_ update: Update) -> Merged {
        guard update.gradedPlies > gradedPlies else { return .stale }
        guard (0...gradedPlies).contains(update.from) else { return .gap }
        func splice<T>(_ old: [T], _ new: [T], filler: T) -> [T] {
            let start = old + Array(repeating: filler, count: max(0, update.from - old.count))
            return Array(start.prefix(update.from)) + new + Array(start.dropFirst(update.from + new.count))
        }
        var merged = self
        merged.gradedPlies = update.gradedPlies
        merged.totalPlies = update.totalPlies
        merged.evals = splice(evals, update.evals, filler: 0)
        merged.best = splice(best.split(separator: " "), update.best.split(separator: " "), filler: "-")
            .joined(separator: " ")
        merged.judgements = String(splice(Array(judgements), Array(update.judgements), filler: "."))
        return .updated(merged)
    }

    // MARK: Counts

    public struct CountRow: Hashable, Sendable {
        public var judgement: Judgement
        public var yours: Int
        public var opponents: Int
    }

    /// The table of grades. Forced and interesting moves appear only when there are any.
    /// - Parameter white: the server's counters; the index is the judgement's raw value.
    public static func countRows(white: [Int], black: [Int], you: Side) -> [CountRow] {
        func count(_ counts: [Int], _ judgement: Judgement) -> Int {
            counts.indices.contains(judgement.rawValue) ? counts[judgement.rawValue] : 0
        }
        let (yours, opponents) = you == .white ? (white, black) : (black, white)
        return Judgement.allCases.compactMap { judgement in
            let row = CountRow(
                judgement: judgement, yours: count(yours, judgement), opponents: count(opponents, judgement))
            let isRare = judgement == .forced || judgement == .interesting
            return isRare && row.yours + row.opponents == 0 ? nil : row
        }
    }
}

/// The evaluation graph, the viewer's side up. Points lie between 0 and 1: `x` along the game, `y` from the top.
public struct EvaluationGraph: Hashable, Sendable {
    public struct Point: Hashable, Sendable {
        public var x: Double
        public var y: Double
    }

    public struct Tick: Hashable, Sendable {
        public var x: Double
        public var ply: Int
        public var judgement: Judgement
    }

    public var points: [Point] = []
    /// The viewer's brilliant moves and errors.
    public var ticks: [Tick] = []

    private static let mostPoints = 240

    /// Long games are thinned out to about 240 points.
    public init(_ grades: GameGrades, line: GameLine, viewer: Side) {
        let known = min(grades.gradedPlies + 1, grades.evals.count)
        let step = max(1, (known + Self.mostPoints - 1) / Self.mostPoints)
        var positions = Array(stride(from: 0, to: known, by: step))
        if let last = positions.last, last != known - 1 { positions.append(known - 1) }
        points = positions.map { position in
            let evaluation = Evaluation(rawValue: grades.evals[position]).seen(by: viewer)
            return Point(x: Self.x(position, of: grades.totalPlies), y: 1 - evaluation.winPercent / 100)
        }
        let shown: Set<Judgement> = [.brilliant, .inaccuracy, .mistake, .miss, .blunder]
        ticks = (0..<max(0, grades.gradedPlies)).compactMap { ply in
            guard line.mover(of: ply) == viewer, let judgement = grades.judgement(of: ply), shown.contains(judgement)
            else {
                return nil
            }
            return Tick(x: Self.x(ply + 1, of: grades.totalPlies), ply: ply, judgement: judgement)
        }
    }

    /// Where a position lies on the graph; also for the cursor.
    public static func x(_ position: Int, of totalPlies: Int) -> Double {
        totalPlies > 0 ? Double(min(max(position, 0), totalPlies)) / Double(totalPlies) : 0
    }
}
