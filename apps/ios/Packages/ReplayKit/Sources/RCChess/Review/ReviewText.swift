/// Lines of the review that are built from the board and the grades.
public enum ReviewText {
    /// Why a move has its grade: "Missed Rxf5, which wins a bishop."
    public static func reason(_ line: GameLine, _ grades: GameGrades?, ply: Int) -> String {
        guard let grades, let judgement = grades.judgement(of: ply), let before = grades.evaluation(at: ply),
            line.fens.indices.contains(ply), let position = try? Chess(fen: line.fens[ply])
        else { return "Still analysing this move." }
        let score = before.seen(by: line.mover(of: ply))
        let best = grades.bestMove(before: ply).flatMap { uci in
            var position = position
            return position.play(uci: uci)
        }
        return reason(judgement, best: best?.san, winBefore: score.winPercent) {
            if let moves = score.movesToMate, score.rawValue > 0, moves > 0 { return ", a mate in \(moves)" }
            guard let best, let captured = best.captured, position.exchangeGain(best.squares) ?? 0 > 0 else {
                return nil
            }
            return ", which wins a \(captured.name)"
        }
    }

    /// - Parameters:
    ///   - best: SAN of the engine's move, when it is known.
    ///   - winBefore: the mover's chance to win before the move, in percent.
    ///   - missed: what the engine's move would have won, for a miss.
    static func reason(
        _ judgement: Judgement, best: String?, winBefore: Double = 50, missed: () -> String? = { nil }
    ) -> String {
        switch judgement {
        case .book: return "Known opening theory."
        case .forced: return "The only legal move."
        case .best: return "The engine’s top choice."
        case .excellent: return "Almost as good as the engine’s move\(best.map { ", \($0)" } ?? "")."
        case .good:
            return "Fine; \(best.map { "\($0) was a little better" } ?? "the engine had a slightly better move")."
        case .great:
            return
                "The only move that keeps \(winBefore >= 70 ? "the win" : winBefore >= 40 ? "the draw" : "the hold")."
        case .brilliant: return "A sound sacrifice."
        case .interesting: return "An interesting try."
        case .inaccuracy, .mistake, .blunder:
            return best.map { "Engine preferred \($0)." } ?? "The engine had a better move."
        case .miss: return best.map { "Missed \($0)\(missed() ?? "")." } ?? "Missed a chance here."
        }
    }

    /// "The engine stopped at move 16 of 27. Moves 1 to 15 are graded below."
    public static func failure(startPly: Int, totalPlies: Int, failedAtPly: Int) -> String {
        func number(_ ply: Int) -> Int { (startPly + ply) / 2 + 1 }
        let last = max(1, totalPlies) - 1
        let stopped = number(min(max(0, failedAtPly), last))
        let first = number(0)
        let lead = "The engine stopped at move \(stopped) of \(number(last))."
        if stopped - 1 < first { return "\(lead) No move was graded before it stopped." }
        if stopped - 1 == first { return "\(lead) Move \(first) is graded below." }
        return "\(lead) Moves \(first) to \(stopped - 1) are graded below."
    }

    /// Progress of the analysis in full moves.
    public struct Progress: Hashable, Sendable {
        /// 0 to 100
        public var percent: Int
        public var movesDone: Int
        public var moves: Int

        /// - Parameter writing: the coach's part, after all grades: searches done and their number (0: not known yet).
        public init(gradedPlies: Int, totalPlies: Int, writing: (done: Int, of: Int)? = nil) {
            moves = (totalPlies + 1) / 2
            movesDone = min(moves, max(totalPlies > 0 ? 1 : 0, (gradedPlies + 1) / 2))
            if let writing {
                percent = 95 + (writing.of > 0 ? 4 * min(writing.done, writing.of) / writing.of : 0)
            } else {
                // The web's rounding: 23 of 40 is 57 %.
                let share = totalPlies > 0 ? Double(gradedPlies) / Double(totalPlies) : 0
                percent = min(100, Int((share * 100 + 0.5).rounded(.down)))
            }
        }
    }
}
