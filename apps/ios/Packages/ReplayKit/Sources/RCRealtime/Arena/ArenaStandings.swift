import RCChess
import RCData

/// The first places of an arena, kept up to date by the server's changes (port of apps/web/features/tournaments/standings.ts).
/// The server sends the new ranks, so nothing is sorted here.
public struct ArenaStandings: Hashable, Sendable {
    /// Rises by one with every game that ends.
    public private(set) var version: Int
    /// How many players the arena has.
    public var total: Int
    /// From rank 1 on, without gaps.
    public private(set) var rows: [StandingRow]

    public init(_ page: Standings) {
        version = page.version
        total = page.total
        rows = page.rows
    }

    public var isComplete: Bool { rows.count >= total }
    /// The `after` of the next page.
    public var lastRank: Int? { rows.last?.rank }

    /// Adds the next page.
    public mutating func append(_ page: Standings) {
        let known = Set(rows.compactMap(\.player.ref))
        rows += page.rows.filter { row in row.rank > rows.count && row.player.ref.map { !known.contains($0) } ?? true }
    }

    public func row(of ref: String?) -> StandingRow? { ref.flatMap { ref in rows.first { $0.player.ref == ref } } }

    public enum Outcome: Hashable, Sendable {
        case applied
        /// A repetition.
        case ignored
        /// Changes are missing: load the standings again, at least at this version.
        case gap(version: Int)
    }

    /// Applies `tournament:standings_delta`.
    public mutating func apply(version next: Int, total newTotal: Int, changed: [StandingRow]) -> Outcome {
        if next <= version { return .ignored }
        if next > version + 1 { return .gap(version: next) }
        // With every player loaded, somebody's first game adds a row instead of dropping one.
        let most = rows.count >= total ? max(rows.count, newTotal) : rows.count
        let moved = Set(changed.compactMap(\.player.ref))
        var list = rows.filter { row in row.player.ref.map { !moved.contains($0) } ?? true }
        for row in changed.sorted(by: { $0.rank < $1.rank }) where row.rank <= most {
            list.insert(row, at: min(max(0, row.rank - 1), list.count))
        }
        list = Array(list.prefix(most))
        for i in list.indices { list[i].rank = i + 1 }
        rows = list
        version = next
        total = newTotal
        return .applied
    }

    /// The person's rank after a change, when their own row is not among the loaded ones.
    public static func shifted(_ rank: Int, of ref: String?, by changed: [StandingRow]) -> Int {
        if let ref, let own = changed.first(where: { $0.player.ref == ref }) { return own.rank }
        var next = rank
        for row in changed {
            // Somebody without a rank comes from below.
            let before = row.prevRank ?? .max
            if before < rank, row.rank >= rank { next -= 1 } else if before > rank, row.rank <= rank { next += 1 }
        }
        return max(1, next)
    }
}
