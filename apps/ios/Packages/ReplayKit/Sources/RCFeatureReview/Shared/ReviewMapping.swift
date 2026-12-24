import Foundation
import RCBoard
import RCChess
import RCData
import RCDesign

// From the server's shapes to those of the board and the design system.

extension Judgement {
    var grade: RCMoveGrade { RCMoveGrade(rawValue: key) ?? .good }
}

extension MoveJudgement {
    /// Nil for a grade this build does not know.
    var judgement: Judgement? { Judgement(key: rawValue) }
    var grade: RCMoveGrade { RCMoveGrade(rawValue: rawValue) ?? .good }
}

extension GameReview.Analysis {
    var grades: GameGrades {
        GameGrades(gradedPlies: gradedPlies, totalPlies: totalPlies, evals: evals, best: best, judgements: j)
    }

    mutating func take(_ grades: GameGrades) {
        gradedPlies = grades.gradedPlies
        totalPlies = grades.totalPlies
        evals = grades.evals
        best = grades.best
        j = grades.judgements
    }
}

extension GameReview {
    var line: GameLine? { GameLine(startFEN: game.startFen, startPly: game.startPly, moves: moves) }
    var opponent: Player { players[you.opposite] }
    /// "1–0": the server sends a hyphen.
    var resultLabel: String { game.result.replacing("1/2", with: "½").replacing("-", with: "–") }
}

extension GameReview.Player {
    /// "1203", "1203?" while the rating is provisional, "≈1400" for the computer.
    var ratingLabel: String? {
        rating.map { "\(kind == .bot ? "≈" : "")\($0)\(provisional == true ? "?" : "")" }
    }

    var look: RCAvatarView.Look { kind == .bot ? .neutral : .person }
}

extension KeyMoment {
    init?(_ moment: ReviewMoment) {
        guard let judgement = moment.judgement.judgement else { return nil }
        self.init(
            ply: moment.ply, moveLabel: moment.moveLabel, judgement: judgement, playedSAN: moment.playedSan, bestUCI: moment.bestUci,
            bestSAN: moment.bestSan, accept: moment.accept, line: moment.line)
    }
}

extension MomentRun.Result {
    init?(_ result: MomentResult?) {
        guard let result, let same = MomentRun.Result(rawValue: result.rawValue) else { return nil }
        self = same
    }
}

extension GameLine {
    /// The board after a ply; -1 is the start.
    func model(after ply: Int, orientation: Side, grades: GameGrades? = nil, transition: BoardTransition = .review) -> BoardModel {
        let ply = clamped(ply)
        var model = BoardModel(fen: fens[ply + 1], orientation: orientation, check: checks[ply + 1], transition: transition)
        if moves.indices.contains(ply) {
            model.lastMove = moves[ply].squares
            if let grade = grades?.judgement(of: ply)?.grade { model.badges = [moves[ply].to: .grade(grade)] }
        }
        return model
    }

    /// "White to move"
    func turn(after ply: Int) -> String { "\(mover(of: clamped(ply) + 1).name) to move" }

    func items(_ grades: GameGrades?) -> [RCMoveItem] {
        RCMoveItem.list(moves.map(\.san), startPly: startPly, grades: moves.indices.map { grades?.judgement(of: $0)?.grade })
    }
}

extension ExerciseBoard {
    /// `best`: the paint of the engine's move.
    func model(orientation: Side, played: (square: Square, judgement: Judgement)? = nil, transition: BoardTransition = .review) -> BoardModel {
        var model = BoardModel(
            fen: fen, orientation: orientation, lastMove: lastMove.map { UCIMove(from: $0.from, to: $0.to) }, check: check, transition: transition)
        for (square, mark) in marks {
            switch mark {
            case .wrongFrom, .wrongTo: model.rings[square] = RCColor.Values.bad.light
            case .solved: model.highlights[square] = .green
            case .shown: model.highlights[square] = .blue
            }
        }
        if let arrow { model.arrows = [BoardArrow(arrow, paint: .color(RCMoveGrade.best.color))] }
        if let badge { model.badges[badge.square] = .grade(badge.kind == .best ? .best : .good) }
        if let played { model.badges[played.square] = .grade(played.judgement.grade) }
        if let mover, let chess = try? Chess(fen: fen) { model.input = .move(mover, chess.boardTargets) }
        return model
    }
}

/// "+0.4", "M3"; "0–1" when there is no move left.
func scoreText(_ evaluation: Evaluation, for viewer: Side) -> String {
    evaluation.movesToMate == 0 ? (evaluation.rawValue > 0 ? "1–0" : "0–1") : evaluation.text(for: viewer)
}

/// "42", "—" for nil.
func percentLabel(_ value: Int?) -> String { value.map(String.init) ?? "—" }

/// "1 Moment", "3 Moments"
func counted(_ count: Int, _ one: String, _ many: String? = nil) -> String { "\(count) \(count == 1 ? one : many ?? one + "s")" }
