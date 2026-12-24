import Foundation
import RCData

/// What the sheet asks for each thing that can be reported, and the body it sends (`packages/contracts/src/http/reports.ts`).
struct ReportForm: Equatable {
    struct Reason: Hashable {
        let id: String
        let title: String
    }

    static let noteLimit = 500

    let target: ReportTarget
    var reason: String
    var note = ""
    /// A player only: the game it happened in.
    var game: String?

    init(target: ReportTarget) {
        self.target = target
        reason = Self.reasons(target)[0].id
    }

    var title: String {
        switch target {
        case .player(_, let name, _), .game(_, _, let name, _): "Report \(name)"
        case .tournament: "Report Tournament"
        case .coachAnswer: "Report Answer"
        case .sharedPosition: "Report Position"
        case .mistake, .puzzle: "Report Position"
        }
    }

    var subject: String? {
        switch target {
        case .tournament(let name, _, _): name
        case .game: "About this game"
        case .coachAnswer: "The coach's answers are written by AI. Tell us what is wrong with this one."
        default: nil
        }
    }

    var reasons: [Reason] { Self.reasons(target) }

    private static func reasons(_ target: ReportTarget) -> [Reason] {
        func list<R: RawRepresentable<String>>(_ pairs: (R, String)...) -> [Reason] { pairs.map { Reason(id: $0.0.rawValue, title: $0.1) } }
        return switch target {
        case .player:
            list(
                (Report.PlayerReason.cheating, "Cheating"), (.abuse, "Abuse"), (.inappropriateName, "Inappropriate name or picture"), (.other, "Other"))
        case .game: list((Report.GameReason.cheating, "Cheating"), (.abuse, "Abuse"), (.other, "Other"))
        case .tournament: list((Report.PlayerReason.inappropriateName, "Inappropriate name or text"), (.abuse, "Abuse"), (.other, "Other"))
        case .coachAnswer: list((Report.CoachReason.offensive, "Offensive or harmful"), (.wrong, "Wrong about the chess"), (.other, "Other"))
        case .sharedPosition: list((Report.PositionReason.inappropriateName, "Inappropriate name or note"), (.abuse, "Abuse"), (.other, "Other"))
        case .mistake, .puzzle:
            list(
                (Report.ContentReason.wrongSolution, "The solution is wrong"), (.betterMove, "There is a better move"),
                (.illegalMove, "A move is illegal"), (.textWrong, "The explanation is wrong"), (.other, "Something else"))
        }
    }

    /// Whom the person can block after the report.
    var player: (username: String, name: String)? {
        switch target {
        case .player(_, let name, let username), .game(_, _, let name, let username): username.map { ($0, name) }
        default: nil
        }
    }

    /// A game cannot be reported for a bad name.
    var takesGame: Bool { if case .player = target { reason != Report.PlayerReason.inappropriateName.rawValue } else { false } }

    var report: Report {
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let note = text.isEmpty ? nil : String(text.prefix(Self.noteLimit))
        switch target {
        case .player(let ref, _, _):
            if takesGame, let game { return .game(ref: game, playerRef: ref, .init(rawValue: reason) ?? .other, note: note) }
            return .player(ref: ref, .init(rawValue: reason) ?? .other, note: note)
        case .game(let ref, let playerRef, _, _): return .game(ref: ref, playerRef: playerRef, .init(rawValue: reason) ?? .other, note: note)
        case .tournament(let name, let hostRef, _):
            let about = "Tournament “\(name)”" + (note.map { ": \($0)" } ?? "")
            return .player(ref: hostRef, .init(rawValue: reason) ?? .other, note: String(about.prefix(Self.noteLimit)))
        case .coachAnswer(let ref): return .coachAnswer(ref: ref, .init(rawValue: reason) ?? .other, note: note)
        case .sharedPosition(let code): return .sharedPosition(code: code, .init(rawValue: reason) ?? .other, note: note)
        case .mistake(let ref, let fen): return .mistake(ref: ref, fen: fen, .init(rawValue: reason) ?? .other, note: note)
        case .puzzle(let id, let fen): return .puzzle(id: id, fen: fen, .init(rawValue: reason) ?? .other, note: note)
        }
    }

    static func problem(_ error: APIError) -> String {
        guard error.code == .rateLimited else { return "Couldn't send the report. Try again." }
        guard let wait = error.retryAfter else { return "Too many reports. Try again later." }
        let minutes = max(1, Int((Double(wait.components.seconds) / 60).rounded(.up)))
        return "Too many reports. Try again in \(minutes) min."
    }
}
