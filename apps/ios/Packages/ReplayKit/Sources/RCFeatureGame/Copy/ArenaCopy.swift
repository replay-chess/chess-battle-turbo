import RCChess
import RCRealtime

/// The arena around a game (docs/native/analysis/10 §C).
enum ArenaCopy {
    static let aborted = "This game was aborted. No points either way."
    static let counting = "Counting the arena points…"

    static func ordinal(_ n: Int) -> String {
        if (11...13).contains(n % 100) { return "\(n)th" }
        return switch n % 10 {
        case 1: "\(n)st"
        case 2: "\(n)nd"
        case 3: "\(n)rd"
        default: "\(n)th"
        }
    }

    /// "18:42", "1:02:05"
    static func left(_ time: Milliseconds) -> String {
        let s = max(0, (time + 999) / 1000)
        let tail = "\(s % 60 < 10 ? "0" : "")\(s % 60)"
        guard s >= 3600 else { return "\(s / 60):\(tail)" }
        return "\(s / 3600):\(s / 60 % 60 < 10 ? "0" : "")\(s / 60 % 60):\(tail)"
    }

    static func isClosed(_ arena: GameTournament, now: Milliseconds) -> Bool { arena.arenaClosed || arena.endsAt <= now }

    /// "18:42 · 3rd · 14 pts" under the name of the arena.
    static func strip(_ arena: GameTournament, now: Milliseconds) -> String {
        if isClosed(arena, now: now) { return "Arena closed · this game still counts" }
        var parts = ["\(left(arena.endsAt - now)) left"]
        if let place = arena.place {
            parts.append("you’re \(ordinal(place))")
            if let points = arena.points { parts.append("\(points) pts") }
        } else {
            parts.append("\(arena.of) \(arena.of == 1 ? "player" : "players")")
        }
        return parts.joined(separator: " · ")
    }

    /// "+2 points · 2× streak · 3rd of 41 · 18:42 left in the arena"
    static func result(_ arena: GameResultReport.Arena, side: Side, now: Milliseconds) -> String {
        let mine = arena.sides[side]
        var parts = ["+\(mine.points) \(mine.points == 1 ? "point" : "points")"]
        if mine.fire { parts.append("2× streak") }
        if let rank = mine.rank { parts.append("\(ordinal(rank)) of \(arena.of)") }
        let time = arena.endsAt - now
        parts.append(arena.arenaClosed || time <= 0 ? "the arena has closed" : "\(left(time)) left in the arena")
        return parts.joined(separator: " · ")
    }
}
